package app.stormusic;

import androidx.media3.common.C;
import androidx.media3.common.audio.BaseAudioProcessor;
import java.nio.ByteBuffer;

@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
final class MusicAudioProcessor extends BaseAudioProcessor {
    private final boolean preferFloatOutput;
    private volatile AudioProfile profile;
    private double loudnessDb = Double.NaN;
    private boolean newStream;
    private PlaybackGain gain;

    /** Legacy constructor keeping 16-bit output & -16 LUFS defaults for backward-compatible unit tests. */
    MusicAudioProcessor() {
        this(false, AudioProfile.LEGACY_QUIET);
    }

    MusicAudioProcessor(boolean preferFloatOutput, AudioProfile initialProfile) {
        this.preferFloatOutput = preferFloatOutput;
        this.profile = initialProfile == null ? AudioProfile.DEFAULT : initialProfile;
    }

    void setProfile(AudioProfile next) {
        if (next != null) this.profile = next;
    }

    AudioProfile getProfile() {
        return profile;
    }

    boolean isFloatOutputActive() {
        return outputAudioFormat != AudioFormat.NOT_SET && outputAudioFormat.encoding == C.ENCODING_PCM_FLOAT;
    }

    int activeSampleRate() {
        return outputAudioFormat != AudioFormat.NOT_SET ? outputAudioFormat.sampleRate : 0;
    }

    void beginStream(double loudnessDb) {
        this.loudnessDb = loudnessDb;
        newStream = true;
    }

    @Override protected AudioFormat onConfigure(AudioFormat format) throws UnhandledAudioFormatException {
        if (format.encoding != C.ENCODING_PCM_16BIT && format.encoding != C.ENCODING_PCM_FLOAT) {
            throw new UnhandledAudioFormatException(format);
        }
        int outEncoding = preferFloatOutput ? C.ENCODING_PCM_FLOAT : format.encoding;
        return new AudioFormat(format.sampleRate, format.channelCount, outEncoding);
    }

    @Override protected void onFlush() {
        gain = inputAudioFormat == AudioFormat.NOT_SET ? null :
                new PlaybackGain(inputAudioFormat.sampleRate, inputAudioFormat.channelCount, loudnessDb, profile);
        newStream = false;
    }

    @Override public void queueInput(ByteBuffer input) {
        if (!input.hasRemaining()) return;
        if (input.remaining() % inputAudioFormat.bytesPerFrame != 0) {
            throw new IllegalArgumentException("Incomplete PCM frame");
        }
        if (gain == null) onFlush();
        boolean floatIn = inputAudioFormat.encoding == C.ENCODING_PCM_FLOAT;
        boolean floatOut = outputAudioFormat.encoding == C.ENCODING_PCM_FLOAT;
        int inputSamples = input.remaining() / (floatIn ? 4 : 2);
        int outBytesPerSample = floatOut ? 4 : 2;
        ByteBuffer output = replaceOutputBuffer(inputSamples * outBytesPerSample + gain.bufferedBytes(floatOut));
        if (newStream) {
            gain.drain(output, floatOut);
            onFlush();
        } else {
            gain.updateProfile(profile);
        }
        gain.process(input, floatIn, output, floatOut);
        output.flip();
    }

    @Override protected void onQueueEndOfStream() {
        if (gain == null || gain.bufferedSamples() == 0) return;
        boolean floatOut = outputAudioFormat.encoding == C.ENCODING_PCM_FLOAT;
        ByteBuffer output = replaceOutputBuffer(gain.bufferedBytes(floatOut));
        gain.drain(output, floatOut);
        output.flip();
    }

    @Override protected void onReset() {
        gain = null;
    }
}
