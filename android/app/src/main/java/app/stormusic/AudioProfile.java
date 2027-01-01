package app.stormusic;

import org.json.JSONArray;
import org.json.JSONObject;
import java.util.Arrays;

/** Immutable studio DSP profile shared safely between UI/service and the audio rendering thread. */
final class AudioProfile {
    static final int BAND_COUNT = 10;
    static final double[] BAND_FREQUENCIES = {31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000};
    static final double MIN_BAND_DB = -9.0;
    static final double MAX_BAND_DB = 9.0;

    static final String LOUDNESS_OFF = "off";
    static final String LOUDNESS_NORMAL = "normal";
    static final String LOUDNESS_LOUD = "loud";
    static final String LOUDNESS_QUIET = "quiet";

    static final AudioProfile DEFAULT = new AudioProfile(
            LOUDNESS_NORMAL, "puro", presetBands("puro"), false, true);
    static final AudioProfile LEGACY_QUIET = new AudioProfile(
            LOUDNESS_QUIET, "puro", presetBands("puro"), false, true);

    final String loudnessMode;
    final String eqPreset;
    final double[] eqBands;
    final boolean crossfeed;
    final boolean truePeakLimiter;

    AudioProfile(String loudnessMode, String eqPreset, double[] eqBands, boolean crossfeed, boolean truePeakLimiter) {
        this.loudnessMode = normalizeLoudnessMode(loudnessMode);
        this.eqPreset = normalizePreset(eqPreset);
        this.eqBands = sanitizeBands(this.eqPreset, eqBands);
        this.crossfeed = crossfeed;
        this.truePeakLimiter = truePeakLimiter;
    }

    static String normalizeLoudnessMode(String raw) {
        if (raw == null) return LOUDNESS_NORMAL;
        switch (raw.trim().toLowerCase(java.util.Locale.ROOT)) {
            case LOUDNESS_OFF: return LOUDNESS_OFF;
            case LOUDNESS_LOUD: return LOUDNESS_LOUD;
            case LOUDNESS_QUIET: return LOUDNESS_QUIET;
            default: return LOUDNESS_NORMAL;
        }
    }

    static String normalizePreset(String raw) {
        if (raw == null) return "puro";
        switch (raw.trim().toLowerCase(java.util.Locale.ROOT)) {
            case "neutro":
            case "puro":
                return "puro";
            case "estudio":
                return "estudio";
            case "grave":
            case "graves":
                return "graves";
            case "voz":
                return "voz";
            case "brilho":
                return "brilho";
            case "acustico":
                return "acustico";
            case "carro":
                return "carro";
            case "personalizado":
                return "personalizado";
            default:
                return "puro";
        }
    }

    static double[] presetBands(String preset) {
        switch (normalizePreset(preset)) {
            case "estudio":
                return new double[]{1.5, 1.0, 0.5, 0.0, -0.5, 0.0, 0.5, 1.2, 1.5, 1.0};
            case "graves":
                return new double[]{4.0, 3.5, 2.0, 0.5, -0.5, -0.5, 0.0, 0.5, 1.0, 0.5};
            case "voz":
                return new double[]{-1.5, -1.0, -0.5, 0.5, 1.5, 2.5, 2.5, 1.5, 0.5, 0.0};
            case "brilho":
                return new double[]{-0.5, 0.0, 0.0, 0.0, 0.0, 0.5, 1.5, 2.5, 3.0, 2.5};
            case "acustico":
                return new double[]{1.5, 1.0, 0.5, 0.0, 0.5, 1.0, 1.5, 1.5, 1.0, 1.5};
            case "carro":
                return new double[]{3.0, 2.0, 0.5, -1.0, -0.5, 0.5, 1.5, 2.0, 2.0, 1.5};
            default:
                return new double[BAND_COUNT];
        }
    }

    private static double[] sanitizeBands(String preset, double[] input) {
        if (!"personalizado".equals(preset)) {
            return presetBands(preset);
        }
        double[] out = new double[BAND_COUNT];
        if (input != null) {
            int n = Math.min(BAND_COUNT, input.length);
            for (int i = 0; i < n; i++) {
                double v = input[i];
                out[i] = Double.isFinite(v) ? Math.max(MIN_BAND_DB, Math.min(MAX_BAND_DB, v)) : 0.0;
            }
        }
        return out;
    }

    double targetLufs() {
        switch (loudnessMode) {
            case LOUDNESS_OFF: return Double.NaN;
            case LOUDNESS_LOUD: return -11.0;
            case LOUDNESS_QUIET: return -16.0;
            default: return -14.0;
        }
    }

    /** Offset in dB relative to YouTube's -14 LUFS loudnessDb reference. */
    double sourceOffsetDb() {
        switch (loudnessMode) {
            case LOUDNESS_OFF: return Double.NaN;
            case LOUDNESS_LOUD: return 3.0;
            case LOUDNESS_QUIET: return -2.0;
            default: return 0.0;
        }
    }

    /** True-peak limiter ceiling in dBTP. */
    double ceilingDb() {
        switch (loudnessMode) {
            case LOUDNESS_OFF: return -0.3;
            case LOUDNESS_LOUD: return -1.2;
            case LOUDNESS_QUIET: return -2.0;
            default: return -1.0;
        }
    }

    boolean hasActiveEq() {
        for (double gain : eqBands) {
            if (Math.abs(gain) > 0.05) return true;
        }
        return false;
    }

    /**
     * Automatic negative preamp accounting for overlapping adjacent EQ bands so boosted
     * bass/treble presets never drive the limiter into heavy pumping or crackles.
     */
    double eqAutoPreampDb() {
        double maxComposite = 0.0;
        for (int i = 0; i < eqBands.length; i++) {
            double left = i > 0 && eqBands[i - 1] > 0 ? eqBands[i - 1] * 0.45 : 0.0;
            double right = i + 1 < eqBands.length && eqBands[i + 1] > 0 ? eqBands[i + 1] * 0.45 : 0.0;
            double center = Math.max(0.0, eqBands[i]);
            double combined = center + left + right;
            if (combined > maxComposite) maxComposite = combined;
        }
        if (maxComposite <= 0.1) return 0.0;
        return -Math.min(MAX_BAND_DB, maxComposite);
    }

    static AudioProfile fromJson(JSONObject obj) {
        if (obj == null) return DEFAULT;
        String mode = obj.has("loudnessMode")
                ? obj.optString("loudnessMode", LOUDNESS_NORMAL)
                : (obj.optBoolean("normalize", true) ? LOUDNESS_NORMAL : LOUDNESS_OFF);
        String preset = obj.optString("eq", obj.optString("eqPreset", "puro"));
        double[] bands = null;
        JSONArray rawBands = obj.optJSONArray("eqBands");
        if (rawBands != null && rawBands.length() > 0) {
            bands = new double[BAND_COUNT];
            for (int i = 0; i < Math.min(BAND_COUNT, rawBands.length()); i++) {
                bands[i] = rawBands.optDouble(i, 0.0);
            }
        }
        boolean crossfeed = obj.optBoolean("crossfeed", false);
        boolean limiter = obj.optBoolean("truePeakLimiter", true);
        return new AudioProfile(mode, preset, bands, crossfeed, limiter);
    }

    JSONObject toJson() {
        JSONObject out = new JSONObject();
        try {
            out.put("loudnessMode", loudnessMode);
            out.put("normalize", !LOUDNESS_OFF.equals(loudnessMode));
            out.put("eq", eqPreset);
            JSONArray bands = new JSONArray();
            for (double v : eqBands) bands.put(v);
            out.put("eqBands", bands);
            out.put("crossfeed", crossfeed);
            out.put("truePeakLimiter", truePeakLimiter);
        } catch (Exception ignored) { }
        return out;
    }

    @Override public boolean equals(Object other) {
        if (this == other) return true;
        if (!(other instanceof AudioProfile)) return false;
        AudioProfile that = (AudioProfile) other;
        return crossfeed == that.crossfeed
                && truePeakLimiter == that.truePeakLimiter
                && loudnessMode.equals(that.loudnessMode)
                && eqPreset.equals(that.eqPreset)
                && Arrays.equals(eqBands, that.eqBands);
    }

    @Override public int hashCode() {
        int result = loudnessMode.hashCode();
        result = 31 * result + eqPreset.hashCode();
        result = 31 * result + Arrays.hashCode(eqBands);
        result = 31 * result + (crossfeed ? 1 : 0);
        result = 31 * result + (truePeakLimiter ? 1 : 0);
        return result;
    }
}
