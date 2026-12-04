package app.stormusic;

import static org.junit.Assert.*;
import org.junit.Test;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Random;

public class PlaybackGainTest {
    private static ByteBuffer buffer(int bytes) {
        return ByteBuffer.allocate(bytes).order(ByteOrder.nativeOrder());
    }

    private static short[] tone(int rate, int frames, double amplitude) {
        short[] pcm = new short[frames * 2];
        for (int f = 0; f < frames; f++) {
            short value = (short) Math.round(amplitude * 32767 * Math.sin(2 * Math.PI * 1000 * f / rate));
            pcm[f*2] = value;
            pcm[f*2+1] = (short) -value;
        }
        return pcm;
    }

    private static short[] render(short[] samples, int rate, int channels, double tag, int chunkFrames) {
        PlaybackGain gain = new PlaybackGain(rate, channels, tag);
        ByteBuffer input = buffer(samples.length * 2);
        input.asShortBuffer().put(samples);
        ByteBuffer output = buffer(input.capacity());
        while (input.position() < input.capacity()) {
            input.limit(Math.min(input.capacity(), input.position() + chunkFrames * channels * 2));
            gain.process(input, output);
        }
        gain.drain(output);
        gain.drain(output);
        assertEquals("all PCM frames delivered exactly once", input.capacity(), output.position());
        assertEquals(0, gain.bufferedBytes());
        short[] result = new short[samples.length];
        output.flip();
        output.asShortBuffer().get(result);
        return result;
    }

    private static double rms(short[] samples, int from, int to) {
        double sum = 0;
        for (int i = from; i < to; i++) sum += (double) samples[i] * samples[i];
        return Math.sqrt(sum / (to - from));
    }

    @Test public void normalizesFromTheOpeningAndKeepsStereoAtBothSampleRates() {
        for (int rate : new int[]{44100, 48000}) {
            for (boolean tagged : new boolean[]{false, true}) {
                short[] quiet = render(tone(rate, rate*2, 0.08), rate, 2, tagged ? -8 : Double.NaN, 193);
                short[] loud = render(tone(rate, rate*2, 0.8), rate, 2, tagged ? 12 : Double.NaN, 479);
                for (int start : new int[]{0, rate, rate*3}) {
                    double diff = 20 * Math.log10(rms(loud, start, start+rate/5) / rms(quiet, start, start+rate/5));
                    assertEquals("20 dB input gap", 0, diff, 0.15);
                }
                for (int i = 0; i < loud.length; i+=2) assertEquals(-loud[i], loud[i+1], 1);
            }
        }
    }

    @Test public void leadingSilenceDoesNotBiasTheOpeningLevel() {
        int rate = 48000;
        short[] padded = new short[rate * 4];
        short[] music = tone(rate, rate, 0.08);
        System.arraycopy(music, 0, padded, rate * 2, music.length);
        short[] result = render(padded, rate, 2, Double.NaN, 511);
        short[] immediate = render(music, rate, 2, Double.NaN, 701);
        for (int i = 0; i < rate * 2; i++) assertEquals(0, result[i]);
        for (int i = 0; i < immediate.length; i++) assertEquals(immediate[i], result[rate * 2 + i]);
    }

    @Test public void limiterCatchesInterSamplePeaksAndIsolatedTransients() {
        int rate = 48000;
        short[] pcm = new short[rate * 2 + 222];
        // Fs/4 at a 45-degree phase has a reconstructed peak 3 dB above its sample peak.
        for (int i = 0; i < rate; i++) pcm[i*2] = (short) ((i % 4 < 2 ? 1 : -1) * 16000);
        pcm[rate*2 + 73] = Short.MIN_VALUE;
        short[] out = render(pcm, rate, 2, -14, 307);
        for (short sample : out) assertTrue(Math.abs((int) sample) <= 26030);
        double peak = rms(out, rate, rate*2) * 2;
        assertTrue("reconstructed peak " + peak, peak <= 26100 && peak >= 25000);
        assertTrue(out[rate*2 + 73] < -20000);
    }

    @Test public void silenceTailsAndBufferSplitsArePreserved() {
        for (int n : new int[]{0, 1, 17, 479, 480, 481, 959, 960, 1441, 5341}) {
            short[] samples = new short[n];
            assertArrayEquals(samples, render(samples, 48000, 1, Double.NaN, 1));
            Random noise = new Random(n);
            for (int i = 0; i < n; i++) samples[i] = (short) noise.nextInt();
            assertArrayEquals(render(samples, 48000, 1, -8, 17), render(samples, 48000, 1, -8, 1024));
        }
    }

    @Test public void media3SwitchesIdenticalFormatsAndDiscardsDelayedAudioOnSeek() throws Exception {
        MusicAudioProcessor processor = new MusicAudioProcessor();
        processor.configure(new androidx.media3.common.audio.AudioProcessor.AudioFormat(48000, 2,
                androidx.media3.common.C.ENCODING_PCM_16BIT));
        processor.beginStream(4);
        processor.flush();
        short[] first = tone(48000, 737, 0.4);
        short[] second = tone(48000, 1431, 0.1);
        ByteBuffer result = buffer((first.length + second.length) * 2);
        ByteBuffer firstInput = buffer(first.length * 2);
        firstInput.asShortBuffer().put(first);
        processor.queueInput(firstInput);
        result.put(processor.getOutput());
        processor.beginStream(-4);
        ByteBuffer secondInput = buffer(second.length * 2);
        secondInput.asShortBuffer().put(second);
        processor.queueInput(secondInput);
        result.put(processor.getOutput());
        processor.queueEndOfStream();
        result.put(processor.getOutput());
        assertTrue(processor.isEnded());
        assertEquals(result.capacity(), result.position());
        result.flip();
        for (short value : first) assertEquals(value * Math.pow(10, -6.0/20), result.getShort(), 0.51);
        for (short value : second) assertEquals(value * Math.pow(10, 2.0/20), result.getShort(), 0.51);

        processor.flush();
        firstInput.rewind();
        processor.queueInput(firstInput);
        processor.getOutput();
        processor.flush();
        processor.queueEndOfStream();
        assertEquals(0, processor.getOutput().remaining());
        processor.reset();
    }

    @Test public void taggedTracksRetainQuietVersesAndTransientShapeBelowTheCeiling() {
        short[] pcm = tone(48000, 48000, 0.25);
        for (int i = pcm.length/2; i < pcm.length; i++) pcm[i] /= 8;
        short[] out = render(pcm, 48000, 2, -5, 512);
        double expected = Math.pow(10, 3.0 / 20);
        for (int i = 0; i < pcm.length; i++) assertEquals(pcm[i] * expected, out[i], 0.501);
    }
}
