package app.stormusic;

import java.nio.ByteBuffer;

/**
 * 64-bit internal studio audio chain: 10-band RBJ biquad EQ with auto-preamp,
 * optional BS2B natural headphone crossfeed, Spotify-calibrated loudness gain,
 * and 4x windowed-sinc look-ahead true-peak limiting.
 * All buffers are preallocated and reused on the audio thread.
 */
final class PlaybackGain {
    private static final int TAPS = 16;
    private static final double[][] PHASES = interpolationFilters();
    private static final double FIR_BOUND = filterBound();
    private static final double CROSSFEED_CUTOFF_HZ = 700.0;
    private static final double CROSSFEED_MIX = 0.28; // zero-coloration Bauer BS2B cross-channel blend (~ -8.2 dB on hard-panned lows)

    private final int sampleRate;
    private final int channels;
    private final double sourceLoudnessDb;
    private final double release;
    private final double[] smoothRamp;
    private final BiquadBand[] eqBands;
    private final double crossfeedAlpha;
    private double crossfeedLowL;
    private double crossfeedLowR;

    private AudioProfile profile;
    private double sourceGain;
    private TrackLoudness meter;
    private double ceiling;
    private double softKneeThreshold;
    private double softKneeCeiling;
    private boolean softKneeActive;
    private double eqPreampGain = 1.0;
    private boolean eqActive;
    private boolean crossfeedActive;
    private boolean limiterActive;
    private boolean loudnessOff;

    private Block older, pending, incoming;
    private double lastGain = Double.NaN;

    /** Legacy constructor preserving exact -16 LUFS / -2 dBTP flat behavior for compatibility. */
    PlaybackGain(int rate, int channels, double sourceLoudnessDb) {
        this(rate, channels, sourceLoudnessDb, AudioProfile.LEGACY_QUIET);
    }

    PlaybackGain(int rate, int channels, double sourceLoudnessDb, AudioProfile initialProfile) {
        this.sampleRate = rate;
        this.channels = channels;
        this.sourceLoudnessDb = sourceLoudnessDb;
        int frames = Math.max(TAPS, Math.round(rate / 100f));
        release = -Math.expm1(-frames / (0.30 * rate));
        smoothRamp = new double[frames];
        for (int f = 0; f < frames; f++) {
            // Cosine S-curve has zero derivative at both block boundaries, eliminating 100 Hz gain-step crackles.
            smoothRamp[f] = 0.5 - 0.5 * Math.cos(Math.PI * f / frames);
        }
        older = new Block(frames * channels);
        pending = new Block(frames * channels);
        incoming = new Block(frames * channels);
        eqBands = new BiquadBand[AudioProfile.BAND_COUNT];
        for (int i = 0; i < AudioProfile.BAND_COUNT; i++) {
            eqBands[i] = new BiquadBand(channels);
        }
        crossfeedAlpha = 1.0 - Math.exp(-2.0 * Math.PI * CROSSFEED_CUTOFF_HZ / Math.max(8000, rate));
        applyProfile(initialProfile == null ? AudioProfile.DEFAULT : initialProfile, true);
    }

    void updateProfile(AudioProfile next) {
        if (next == null || next.equals(profile)) return;
        applyProfile(next, false);
    }

    private void applyProfile(AudioProfile next, boolean initial) {
        boolean modeChanged = initial || !next.loudnessMode.equals(profile.loudnessMode);
        this.profile = next;
        this.loudnessOff = AudioProfile.LOUDNESS_OFF.equals(next.loudnessMode);
        this.ceiling = Math.pow(10.0, next.ceilingDb() / 20.0);
        this.limiterActive = next.truePeakLimiter;
        this.softKneeActive = next.truePeakLimiter && AudioProfile.LOUDNESS_LOUD.equals(next.loudnessMode);
        // In Loud (-11 LUFS) mode, round micro-peaks smoothly above -2.85 dBFS up to -0.8 dBTP (zero hard-clip crackles).
        this.softKneeThreshold = 0.72;
        this.softKneeCeiling = Math.pow(10.0, -0.8 / 20.0);
        this.crossfeedActive = next.crossfeed && channels == 2;
        this.eqActive = next.hasActiveEq();
        this.eqPreampGain = eqActive ? TrackLoudness.linearGain(next.eqAutoPreampDb()) : 1.0;

        if (eqActive) {
            for (int i = 0; i < AudioProfile.BAND_COUNT; i++) {
                double freq = Math.min(AudioProfile.BAND_FREQUENCIES[i], sampleRate * 0.45);
                int kind = i == 0 ? BiquadBand.LOW_SHELF
                        : (i == AudioProfile.BAND_COUNT - 1 ? BiquadBand.HIGH_SHELF : BiquadBand.PEAKING);
                eqBands[i].configure(kind, sampleRate, freq, next.eqBands[i]);
            }
        } else {
            for (BiquadBand band : eqBands) band.clear();
        }
        if (!crossfeedActive) {
            crossfeedLowL = 0.0;
            crossfeedLowR = 0.0;
        }

        if (loudnessOff) {
            sourceGain = 1.0;
            meter = null;
        } else if (Double.isFinite(sourceLoudnessDb)) {
            sourceGain = TrackLoudness.linearGain(-sourceLoudnessDb + next.sourceOffsetDb());
            meter = null;
        } else {
            sourceGain = Double.NaN;
            if (modeChanged || meter == null) {
                meter = new TrackLoudness(sampleRate, channels, next.targetLufs());
            }
        }
    }

    int bufferedSamples() {
        return older.count + pending.count + incoming.count;
    }

    int bufferedBytes() {
        return bufferedSamples() * 2;
    }

    int bufferedBytes(boolean floatOutput) {
        return bufferedSamples() * (floatOutput ? 4 : 2);
    }

    void process(ByteBuffer input, ByteBuffer output) {
        process(input, false, output, false);
    }

    void process(ByteBuffer input, boolean floatInput, ByteBuffer output, boolean floatOutput) {
        int inSampleBytes = floatInput ? 4 : 2;
        while (input.hasRemaining()) {
            int samplesAvailable = input.remaining() / inSampleBytes;
            int end = Math.min(incoming.samples.length, incoming.count + samplesAvailable);
            if (channels == 2 && (eqActive || crossfeedActive)) {
                while (incoming.count + 1 < end) {
                    double l = floatInput ? input.getFloat() : (input.getShort() / 32768.0);
                    double r = floatInput ? input.getFloat() : (input.getShort() / 32768.0);
                    if (eqActive) {
                        l *= eqPreampGain;
                        r *= eqPreampGain;
                        for (int b = 0; b < AudioProfile.BAND_COUNT; b++) {
                            BiquadBand band = eqBands[b];
                            if (band.active) {
                                l = band.apply(l, 0);
                                r = band.apply(r, 1);
                            }
                        }
                    }
                    if (crossfeedActive) {
                        crossfeedLowL += crossfeedAlpha * (l - crossfeedLowL);
                        crossfeedLowR += crossfeedAlpha * (r - crossfeedLowR);
                        // Zero-coloration BS2B: mono/center signals have (lowR - lowL) == 0 -> exact 0 dB tonal balance.
                        double diff = CROSSFEED_MIX * (crossfeedLowR - crossfeedLowL);
                        l += diff;
                        r -= diff;
                    }
                    incoming.samples[incoming.count++] = l;
                    incoming.samples[incoming.count++] = r;
                    incoming.peak = Math.max(incoming.peak, Math.max(Math.abs(l), Math.abs(r)));
                }
                while (incoming.count < end) {
                    double s = floatInput ? input.getFloat() : (input.getShort() / 32768.0);
                    incoming.samples[incoming.count++] = s;
                    incoming.peak = Math.max(incoming.peak, Math.abs(s));
                }
            } else if (eqActive) {
                while (incoming.count < end) {
                    int ch = incoming.count % channels;
                    double s = (floatInput ? input.getFloat() : (input.getShort() / 32768.0)) * eqPreampGain;
                    for (int b = 0; b < AudioProfile.BAND_COUNT; b++) {
                        BiquadBand band = eqBands[b];
                        if (band.active) s = band.apply(s, ch);
                    }
                    incoming.samples[incoming.count++] = s;
                    incoming.peak = Math.max(incoming.peak, Math.abs(s));
                }
            } else {
                while (incoming.count < end) {
                    double s = floatInput ? input.getFloat() : (input.getShort() / 32768.0);
                    incoming.samples[incoming.count++] = s;
                    incoming.peak = Math.max(incoming.peak, Math.abs(s));
                }
            }
            if (end == incoming.samples.length) advance(output, floatOutput);
        }
    }

    void drain(ByteBuffer output) {
        drain(output, false);
    }

    void drain(ByteBuffer output, boolean floatOutput) {
        if (incoming.count > 0) advance(output, floatOutput);
        if (pending.count > 0) advance(output, floatOutput);
        if (older.count > 0) advance(output, floatOutput);
    }

    private void advance(ByteBuffer output, boolean floatOutput) {
        if (pending.count > 0) {
            double wanted = loudnessOff ? 1.0 : (meter == null ? sourceGain : meter.measure(pending.samples, pending.count));
            if (limiterActive) {
                double peak = pending.peak;
                // The FIR L1 bound lets us skip interpolation when even the worst-case peak is safe.
                if (Math.max(peak, Math.max(older.peak, incoming.peak)) * wanted * FIR_BOUND > ceiling) {
                    peak = reconstructedPeak();
                }
                pending.gain = peak > 1e-9 ? Math.min(wanted, ceiling / peak) : wanted;
            } else {
                pending.gain = wanted;
            }
        }
        if (older.count > 0) {
            // Both ends of the ramp fit this block. Reach the following block's limit in advance.
            double start = Double.isNaN(lastGain) ? older.gain : Math.min(lastGain, older.gain);
            double end = Math.min(older.gain, pending.count == 0 ? older.gain : pending.gain);
            if (end > start) end = start + (end - start) * release;
            double delta = end - start;
            int frames = older.count / channels;
            boolean useTable = frames == smoothRamp.length;
            int index = 0;
            if (floatOutput) {
                for (int f = 0; f < frames; f++) {
                    double t = useTable ? smoothRamp[f] : (0.5 - 0.5 * Math.cos(Math.PI * f / Math.max(1, frames)));
                    double gain = start + delta * t;
                    for (int ch = 0; ch < channels; ch++) {
                        double out = older.samples[index++] * gain;
                        if (softKneeActive) out = softKnee(out);
                        if (out > 1.0) out = 1.0;
                        else if (out < -1.0) out = -1.0;
                        output.putFloat((float) out);
                    }
                }
            } else {
                for (int f = 0; f < frames; f++) {
                    double t = useTable ? smoothRamp[f] : (0.5 - 0.5 * Math.cos(Math.PI * f / Math.max(1, frames)));
                    double gain = start + delta * t;
                    for (int ch = 0; ch < channels; ch++) {
                        double out = older.samples[index++] * gain;
                        if (softKneeActive) out = softKnee(out);
                        long rounded = Math.round(out * 32768.0);
                        if (rounded > 32767) rounded = 32767;
                        else if (rounded < -32768) rounded = -32768;
                        output.putShort((short) rounded);
                    }
                }
            }
            // A silent block can reach the next gain inaudibly, even after a long silent intro.
            lastGain = older.peak == 0 && pending.count > 0 ? pending.gain : end;
        }
        Block reuse = older;
        older = pending;
        pending = incoming;
        incoming = reuse;
        incoming.count = 0;
        incoming.peak = 0;
    }

    /** C2-continuous tanh soft-knee shaper: bit-transparent below threshold, smoothly rounds peaks below ceiling. */
    private double softKnee(double x) {
        double abs = Math.abs(x);
        if (abs <= softKneeThreshold) return x;
        double span = softKneeCeiling - softKneeThreshold;
        double shaped = softKneeThreshold + span * Math.tanh((abs - softKneeThreshold) / span);
        return x >= 0 ? shaped : -shaped;
    }

    private double reconstructedPeak() {
        double peak = pending.peak;
        // Include the interval crossing each boundary in both adjacent blocks.
        for (int i = -channels; i < pending.count; i++) {
            int start = i - (TAPS / 2 - 1) * channels;
            double a = 0, b = 0, c = 0;
            for (int t = 0, pos = start; t < TAPS; t++, pos += channels) {
                double sample;
                if (pos < 0) sample = pos >= -older.count ? older.samples[older.count + pos] : 0.0;
                else if (pos >= pending.count) sample = pos < pending.count + incoming.count ? incoming.samples[pos - pending.count] : 0.0;
                else sample = pending.samples[pos];
                a += sample * PHASES[0][t];
                b += sample * PHASES[1][t];
                c += sample * PHASES[2][t];
            }
            peak = Math.max(peak, Math.max(Math.abs(a), Math.max(Math.abs(b), Math.abs(c))));
        }
        return peak;
    }

    // Three fractional phases plus the original samples give a 4x windowed-sinc peak estimate.
    private static double[][] interpolationFilters() {
        double[][] phases = new double[3][TAPS];
        for (int phase = 0; phase < phases.length; phase++) {
            double sum = 0;
            for (int t = 0; t < TAPS; t++) {
                double x = t - (TAPS / 2 - 1) - (phase + 1) * 0.25;
                double window = 0.42 + 0.5 * Math.cos(2 * Math.PI * x / TAPS) + 0.08 * Math.cos(4 * Math.PI * x / TAPS);
                phases[phase][t] = window * Math.sin(Math.PI * x) / (Math.PI * x);
                sum += phases[phase][t];
            }
            for (int t = 0; t < TAPS; t++) phases[phase][t] /= sum;
        }
        return phases;
    }

    private static double filterBound() {
        double max = 1;
        for (double[] phase : PHASES) {
            double sum = 0;
            for (double coefficient : phase) sum += Math.abs(coefficient);
            max = Math.max(max, sum);
        }
        return max;
    }

    private static final class Block {
        final double[] samples;
        int count;
        double peak;
        double gain;

        Block(int capacity) { samples = new double[capacity]; }
    }

    /** RBJ Audio EQ Cookbook 64-bit Direct Form II Transposed biquad filter. */
    private static final class BiquadBand {
        static final int LOW_SHELF = 0;
        static final int PEAKING = 1;
        static final int HIGH_SHELF = 2;

        final double[] z1;
        final double[] z2;
        double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
        boolean active;

        BiquadBand(int channels) {
            z1 = new double[channels];
            z2 = new double[channels];
        }

        void clear() {
            active = false;
            b0 = 1; b1 = 0; b2 = 0; a1 = 0; a2 = 0;
            for (int i = 0; i < z1.length; i++) {
                z1[i] = 0;
                z2[i] = 0;
            }
        }

        void configure(int kind, int sampleRate, double freqHz, double gainDb) {
            if (Math.abs(gainDb) <= 0.05) {
                clear();
                return;
            }
            double a = Math.pow(10.0, gainDb / 40.0);
            double w0 = 2.0 * Math.PI * freqHz / sampleRate;
            double cosW0 = Math.cos(w0);
            double sinW0 = Math.sin(w0);
            double nb0, nb1, nb2, na0, na1, na2;
            if (kind == LOW_SHELF) {
                // Maximally-flat Butterworth shelf (S = 1.0), matching Web Audio BiquadFilterNode.
                double alpha = sinW0 * 0.7071067811865476;
                double twoSqrtAAlpha = 2.0 * Math.sqrt(a) * alpha;
                nb0 = a * ((a + 1.0) - (a - 1.0) * cosW0 + twoSqrtAAlpha);
                nb1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cosW0);
                nb2 = a * ((a + 1.0) - (a - 1.0) * cosW0 - twoSqrtAAlpha);
                na0 = (a + 1.0) + (a - 1.0) * cosW0 + twoSqrtAAlpha;
                na1 = -2.0 * ((a - 1.0) + (a + 1.0) * cosW0);
                na2 = (a + 1.0) + (a - 1.0) * cosW0 - twoSqrtAAlpha;
            } else if (kind == HIGH_SHELF) {
                double alpha = sinW0 * 0.7071067811865476;
                double twoSqrtAAlpha = 2.0 * Math.sqrt(a) * alpha;
                nb0 = a * ((a + 1.0) + (a - 1.0) * cosW0 + twoSqrtAAlpha);
                nb1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cosW0);
                nb2 = a * ((a + 1.0) + (a - 1.0) * cosW0 - twoSqrtAAlpha);
                na0 = (a + 1.0) - (a - 1.0) * cosW0 + twoSqrtAAlpha;
                na1 = 2.0 * ((a - 1.0) - (a + 1.0) * cosW0);
                na2 = (a + 1.0) - (a - 1.0) * cosW0 - twoSqrtAAlpha;
            } else {
                // Constant-Q 1-octave peaking EQ (Q = sqrt(2))
                double alpha = sinW0 / (2.0 * 1.41421356);
                nb0 = 1.0 + alpha * a;
                nb1 = -2.0 * cosW0;
                nb2 = 1.0 - alpha * a;
                na0 = 1.0 + alpha / a;
                na1 = -2.0 * cosW0;
                na2 = 1.0 - alpha / a;
            }
            b0 = nb0 / na0;
            b1 = nb1 / na0;
            b2 = nb2 / na0;
            a1 = na1 / na0;
            a2 = na2 / na0;
            active = true;
        }

        double apply(double x, int ch) {
            double y = b0 * x + z1[ch];
            z1[ch] = b1 * x - a1 * y + z2[ch];
            z2[ch] = b2 * x - a2 * y;
            return y;
        }
    }
}
