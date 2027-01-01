package app.stormusic;

/** Streaming BS.1770 K-weighted loudness estimator for tracks without a source loudness tag. */
final class TrackLoudness {
    private static final double DEFAULT_TARGET_LUFS = -16.0;
    private final double targetLufs;
    private final Filter shelf;
    private final Filter highPass;
    private final int channels;
    private final double[] recent = new double[4];
    private final double[] energies = new double[96];
    private final long[] counts = new long[96];
    private int hops;
    private int blocks;
    private long hopFrames;
    private double hopEnergy;
    private double totalEnergy;
    private long totalCount;
    private double targetGain = 1;
    private double gain = 1;

    TrackLoudness(int sampleRate, int channels) {
        this(sampleRate, channels, DEFAULT_TARGET_LUFS);
    }

    TrackLoudness(int sampleRate, int channels, double targetLufs) {
        this.channels = channels;
        this.targetLufs = Double.isFinite(targetLufs) ? targetLufs : DEFAULT_TARGET_LUFS;
        // BS.1770 K-weighting, with the two stages transformed for the decoder's sample rate.
        double k = Math.tan(Math.PI * 1681.974450955533 / sampleRate);
        double q = 0.7071752369554196;
        double vh = Math.pow(10, 3.999843853973347 / 20);
        double vb = Math.pow(vh, 0.4996667741545416);
        double a = 1 + k / q + k * k;
        shelf = new Filter(channels, (vh + vb*k/q + k*k)/a, 2*(k*k-vh)/a,
                (vh-vb*k/q+k*k)/a, 2*(k*k-1)/a, (1-k/q+k*k)/a);
        k = Math.tan(Math.PI * 38.13547087602444 / sampleRate);
        q = 0.5003270373238773;
        a = 1 + k/q + k*k;
        highPass = new Filter(channels, 1, -2, 1, 2*(k*k-1)/a, (1-k/q+k*k)/a);
    }

    double measure(short[] pcm, int count) {
        int index = 0;
        double blockEnergy = 0;
        while (index < count) {
            for (int ch = 0; ch < channels; ch++) {
                double value = highPass.apply(shelf.apply(pcm[index++] / 32768.0, ch), ch);
                blockEnergy += value * value;
            }
        }
        return finishBlock(blockEnergy, count / channels);
    }

    double measure(double[] pcm, int count) {
        int index = 0;
        double blockEnergy = 0;
        while (index < count) {
            for (int ch = 0; ch < channels; ch++) {
                double value = highPass.apply(shelf.apply(pcm[index++], ch), ch);
                blockEnergy += value * value;
            }
        }
        return finishBlock(blockEnergy, count / channels);
    }

    private double finishBlock(double blockEnergy, int frames) {
        if (frames <= 0) return gain;
        if (hops == 0 && blocks == 0 && blockEnergy < 0.00001 * frames) return 1;
        hopFrames += frames;
        hopEnergy += blockEnergy;
        double energy = hopEnergy / hopFrames;
        // Bootstrap from the opening audio, then use overlapping 400 ms windows every 100 ms.
        if (++blocks == 10) {
            recent[hops++ % 4] = energy;
            double sum = 0;
            for (double e : recent) sum += e;
            energy = sum / Math.min(hops, 4);
            if (energy > 1.2e-7) {
                int bin = bin(energy);
                energies[bin] += energy;
                counts[bin]++;
                totalEnergy += energy;
                totalCount++;
            }
            if (totalCount > 0) {
                // Exclude pauses and windows over 10 dB below the ungated programme mean.
                int first = bin(totalEnergy / totalCount * 0.1);
                long n = 0;
                sum = 0;
                for (int i = first; i < energies.length; i++) {
                    sum += energies[i];
                    n += counts[i];
                }
                if (n > 0) targetGain = gainForEnergy(sum / n);
            }
            blocks = 0;
            hopFrames = 0;
            hopEnergy = 0;
        } else if (hops == 0) {
            targetGain = gainForEnergy(energy);
        }
        // Once the opening level is known, move the programme gain gently as the estimate
        // improves. The independent peak limiter is still free to act before any transient.
        if (hops < 4) gain = targetGain;
        else gain += (targetGain - gain) * (targetGain < gain ? 0.025 : 0.005);
        return gain;
    }

    private static int bin(double energy) {
        return Math.max(0, Math.min(95, (int) Math.floor(80 + 10 * Math.log10(energy))));
    }

    private double gainForEnergy(double energy) {
        // Don't raise the noise floor of a silent opening.
        if (energy < 0.00001) return 1;
        return linearGain(targetLufs + 0.691 - 10 * Math.log10(energy));
    }

    static double linearGain(double db) {
        return Math.pow(10, Math.max(-30, Math.min(18, db)) / 20);
    }

    private static final class Filter {
        final double b0, b1, b2, a1, a2;
        final double[] z1, z2;

        Filter(int channels, double b0, double b1, double b2, double a1, double a2) {
            this.b0 = b0; this.b1 = b1; this.b2 = b2; this.a1 = a1; this.a2 = a2;
            z1 = new double[channels];
            z2 = new double[channels];
        }

        double apply(double x, int ch) {
            double y = b0 * x + z1[ch];
            z1[ch] = b1 * x - a1 * y + z2[ch];
            z2[ch] = b2 * x - a2 * y;
            return y;
        }
    }
}
