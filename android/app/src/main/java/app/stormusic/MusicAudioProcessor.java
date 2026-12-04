package app.stormusic;

import androidx.media3.common.C;
import androidx.media3.common.audio.BaseAudioProcessor;
import java.nio.ByteBuffer;

@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
final class MusicAudioProcessor extends BaseAudioProcessor {
    private double loudnessDb = Double.NaN;
    private boolean newStream;
    private PlaybackGain gain;

    void beginStream(double loudnessDb) {
        this.loudnessDb = loudnessDb;
        newStream = true;
    }

    @Override protected AudioFormat onConfigure(AudioFormat format) throws UnhandledAudioFormatException {
        if (format.encoding != C.ENCODING_PCM_16BIT) throw new UnhandledAudioFormatException(format);
        return format;
    }

    @Override protected void onFlush() {
        gain = inputAudioFormat == AudioFormat.NOT_SET ? null :
                new PlaybackGain(inputAudioFormat.sampleRate, inputAudioFormat.channelCount, loudnessDb);
        newStream = false;
    }

    @Override public void queueInput(ByteBuffer input) {
        if (!input.hasRemaining()) return;
        if (input.remaining() % inputAudioFormat.bytesPerFrame != 0) {
            throw new IllegalArgumentException("Incomplete PCM frame");
        }
        ByteBuffer output = replaceOutputBuffer(input.remaining() + gain.bufferedBytes());
        if (newStream) {
            gain.drain(output);
            onFlush();
        }
        gain.process(input, output);
        output.flip();
    }

    @Override protected void onQueueEndOfStream() {
        if (gain == null || gain.bufferedBytes() == 0) return;
        ByteBuffer output = replaceOutputBuffer(gain.bufferedBytes());
        gain.drain(output);
        output.flip();
    }

    @Override protected void onReset() {
        gain = null;
    }
}
