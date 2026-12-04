package app.stormusic;

import java.nio.ByteBuffer;

/** Linked-channel PCM gain and look-ahead limiting. All buffers are reused on the audio thread. */
final class PlaybackGain {
    private static final double CEILING = 32768 * Math.pow(10, -2.0 / 20);
    private static final int TAPS = 16;
    private static final double[][] PHASES = interpolationFilters();
    private static final double FIR_BOUND = filterBound();
    private final int channels;
    private final double sourceGain;
    private final TrackLoudness meter;
    private final double release;
    private Block older, pending, incoming;
    private double lastGain = Double.NaN;

    PlaybackGain(int rate, int channels, double sourceLoudnessDb) {
        this.channels = channels;
        // The source tag is the dB offset above its playback reference. Reserve another 2 dB.
        sourceGain = Double.isFinite(sourceLoudnessDb) ? TrackLoudness.linearGain(-sourceLoudnessDb - 2) : Double.NaN;
        meter = Double.isNaN(sourceGain) ? new TrackLoudness(rate, channels) : null;
        int frames = Math.max(TAPS, Math.round(rate / 100f));
        release = -Math.expm1(-frames / (0.20 * rate));
        older = new Block(frames * channels);
        pending = new Block(frames * channels);
        incoming = new Block(frames * channels);
    }

    int bufferedBytes() {
        return (older.count + pending.count + incoming.count) * 2;
    }

    void process(ByteBuffer input, ByteBuffer output) {
        while (input.hasRemaining()) {
            int end = Math.min(incoming.samples.length, incoming.count + input.remaining() / 2);
            while (incoming.count < end) {
                short sample = input.getShort();
                incoming.samples[incoming.count++] = sample;
                incoming.peak = Math.max(incoming.peak, Math.abs((int) sample));
            }
            if (end == incoming.samples.length) advance(output);
        }
    }

    void drain(ByteBuffer output) {
        if (incoming.count > 0) advance(output);
        if (pending.count > 0) advance(output);
        if (older.count > 0) advance(output);
    }

    private void advance(ByteBuffer output) {
        if (pending.count > 0) {
            double wanted = meter == null ? sourceGain : meter.measure(pending.samples, pending.count);
            double peak = pending.peak;
            // The FIR L1 bound lets us skip interpolation when even the worst-case peak is safe.
            if (Math.max(peak, Math.max(older.peak, incoming.peak)) * wanted * FIR_BOUND > CEILING) {
                peak = reconstructedPeak();
            }
            pending.gain = Math.min(wanted, CEILING / Math.max(1, peak));
        }
        if (older.count > 0) {
            // Both ends of the ramp fit this block. Reach the following block's limit in advance.
            double start = Double.isNaN(lastGain) ? older.gain : Math.min(lastGain, older.gain);
            double end = Math.min(older.gain, pending.count == 0 ? older.gain : pending.gain);
            if (end > start) end = start + (end - start) * release;
            double step = (end - start) * channels / older.count;
            double gain = start;
            int index = 0;
            while (index < older.count) {
                for (int ch = 0; ch < channels; ch++) {
                    output.putShort((short) Math.round(older.samples[index++] * gain));
                }
                gain += step;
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

    private double reconstructedPeak() {
        double peak = pending.peak;
        // Include the interval crossing each boundary in both adjacent blocks.
        for (int i = -channels; i < pending.count; i++) {
            int start = i - (TAPS / 2 - 1) * channels;
            double a = 0, b = 0, c = 0;
            for (int t = 0, pos = start; t < TAPS; t++, pos += channels) {
                int sample;
                if (pos < 0) sample = pos >= -older.count ? older.samples[older.count + pos] : 0;
                else if (pos >= pending.count) sample = pos < pending.count + incoming.count ? incoming.samples[pos - pending.count] : 0;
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
                double window = 0.42 + 0.5 * Math.cos(2*Math.PI*x/TAPS) + 0.08 * Math.cos(4*Math.PI*x/TAPS);
                phases[phase][t] = window * Math.sin(Math.PI*x) / (Math.PI*x);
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
        final short[] samples;
        int count;
        double peak;
        double gain;

        Block(int capacity) { samples = new short[capacity]; }
    }
}
