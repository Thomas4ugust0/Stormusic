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

    private static float[] renderFloat(short[] samples, int rate, int channels, double tag, AudioProfile profile) throws Exception {
        MusicAudioProcessor processor = new MusicAudioProcessor(true, profile);
        androidx.media3.common.audio.AudioProcessor.AudioFormat outFmt = processor.configure(
                new androidx.media3.common.audio.AudioProcessor.AudioFormat(rate, channels,
                        androidx.media3.common.C.ENCODING_PCM_16BIT));
        assertEquals(androidx.media3.common.C.ENCODING_PCM_FLOAT, outFmt.encoding);
        processor.beginStream(tag);
        processor.flush();
        ByteBuffer input = buffer(samples.length * 2);
        input.asShortBuffer().put(samples);
        ByteBuffer output = buffer(samples.length * 4);
        int chunkBytes = 512 * channels * 2;
        while (input.position() < input.capacity()) {
            input.limit(Math.min(input.capacity(), input.position() + chunkBytes));
            processor.queueInput(input);
            output.put(processor.getOutput());
        }
        processor.queueEndOfStream();
        output.put(processor.getOutput());
        assertTrue(processor.isEnded());
        assertEquals(samples.length * 4, output.position());
        output.flip();
        float[] result = new float[samples.length];
        output.asFloatBuffer().get(result);
        processor.reset();
        return result;
    }

    private static double rmsFloat(float[] samples, int from, int to, int channelOffset, int stride) {
        double sum = 0;
        int n = 0;
        for (int i = from + channelOffset; i < to; i += stride) {
            sum += (double) samples[i] * samples[i];
            n++;
        }
        return Math.sqrt(sum / Math.max(1, n));
    }

    private static short[] sineFreq(int rate, int frames, double freqHz, double amplitude, boolean leftOnly) {
        short[] pcm = new short[frames * 2];
        for (int f = 0; f < frames; f++) {
            short v = (short) Math.round(amplitude * 32767.0 * Math.sin(2.0 * Math.PI * freqHz * f / rate));
            pcm[f * 2] = v;
            pcm[f * 2 + 1] = leftOnly ? 0 : v;
        }
        return pcm;
    }

    @Test public void float32PipelineCalibratesSpotifyLoudnessModesAndMasterOff() throws Exception {
        int rate = 48000;
        short[] pcm = sineFreq(rate, rate, 1000, 0.25, false);
        float[] off = renderFloat(pcm, rate, 2, 6.0, new AudioProfile("off", "puro", null, false, true));
        float[] normal = renderFloat(pcm, rate, 2, 6.0, new AudioProfile("normal", "puro", null, false, true));
        float[] loud = renderFloat(pcm, rate, 2, 6.0, new AudioProfile("loud", "puro", null, false, true));
        float[] quiet = renderFloat(pcm, rate, 2, 6.0, new AudioProfile("quiet", "puro", null, false, true));

        double rmsOff = rmsFloat(off, rate / 2, rate * 2, 0, 2);
        double rmsNormal = rmsFloat(normal, rate / 2, rate * 2, 0, 2);
        double rmsLoud = rmsFloat(loud, rate / 2, rate * 2, 0, 2);
        double rmsQuiet = rmsFloat(quiet, rate / 2, rate * 2, 0, 2);

        // Off preserves original master (+6 dB above -14 LUFS Normal)
        assertEquals(6.0, 20.0 * Math.log10(rmsOff / rmsNormal), 0.1);
        // Loud (-11 LUFS) is +3 dB above Normal (-14 LUFS)
        assertEquals(3.0, 20.0 * Math.log10(rmsLoud / rmsNormal), 0.1);
        // Normal (-14 LUFS) is +2 dB above Quiet (-16 LUFS)
        assertEquals(2.0, 20.0 * Math.log10(rmsNormal / rmsQuiet), 0.1);
    }

    @Test public void tenBandEqShapesFrequencyResponseWithoutClipping() throws Exception {
        int rate = 48000;
        double[] bassBoost = new double[]{0, 6.0, 0, 0, 0, 0, 0, 0, 0, 0};
        AudioProfile eqProfile = new AudioProfile("off", "personalizado", bassBoost, false, true);
        short[] lowTone = sineFreq(rate, rate, 62.0, 0.35, false);
        short[] midTone = sineFreq(rate, rate, 1000.0, 0.35, false);

        float[] lowOut = renderFloat(lowTone, rate, 2, Double.NaN, eqProfile);
        float[] midOut = renderFloat(midTone, rate, 2, Double.NaN, eqProfile);

        double lowRms = rmsFloat(lowOut, rate / 2, rate * 2, 0, 2);
        double midRms = rmsFloat(midOut, rate / 2, rate * 2, 0, 2);
        // 62 Hz boosted by +6 dB relative to 1 kHz even with auto-preamp applied
        assertTrue("Expected ~6 dB relative bass boost, got " + (20 * Math.log10(lowRms / midRms)),
                20.0 * Math.log10(lowRms / midRms) > 4.5);
        for (float sample : lowOut) assertTrue("No clipping allowed", Math.abs(sample) <= 1.0f);
    }

    @Test public void bs2bCrossfeedBlendsLowFrequenciesAndPreservesHighSeparation() throws Exception {
        int rate = 48000;
        AudioProfile crossfeedOn = new AudioProfile("off", "puro", null, true, true);
        AudioProfile crossfeedOff = new AudioProfile("off", "puro", null, false, true);

        short[] lowLeft = sineFreq(rate, rate, 180.0, 0.4, true);
        short[] highLeft = sineFreq(rate, rate, 6000.0, 0.4, true);
        short[] monoBass = sineFreq(rate, rate, 120.0, 0.4, false);

        float[] lowOff = renderFloat(lowLeft, rate, 2, Double.NaN, crossfeedOff);
        float[] lowOn = renderFloat(lowLeft, rate, 2, Double.NaN, crossfeedOn);
        float[] highOn = renderFloat(highLeft, rate, 2, Double.NaN, crossfeedOn);
        float[] monoOff = renderFloat(monoBass, rate, 2, Double.NaN, crossfeedOff);
        float[] monoOn = renderFloat(monoBass, rate, 2, Double.NaN, crossfeedOn);

        assertEquals(0.0, rmsFloat(lowOff, rate / 2, rate * 2, 1, 2), 1e-6);
        double lowBleed = rmsFloat(lowOn, rate / 2, rate * 2, 1, 2) / rmsFloat(lowOn, rate / 2, rate * 2, 0, 2);
        double highBleed = rmsFloat(highOn, rate / 2, rate * 2, 1, 2) / rmsFloat(highOn, rate / 2, rate * 2, 0, 2);
        assertTrue("Low frequency should crossfeed naturally, got " + lowBleed, lowBleed > 0.25 && lowBleed < 0.45);
        assertTrue("High frequency should remain strongly separated, got " + highBleed, highBleed < lowBleed * 0.35);
        // Zero tonal coloration on mono/centered bass or vocals:
        assertEquals(1.0, rmsFloat(monoOn, rate / 2, rate * 2, 0, 2) / rmsFloat(monoOff, rate / 2, rate * 2, 0, 2), 1e-4);
    }

    @Test public void loudModeWithBassBoostLimitsSmoothlyWithoutHardClippingOrClicks() throws Exception {
        int rate = 48000;
        AudioProfile loudBass = new AudioProfile("loud", "graves", null, false, true);
        // Loud full-scale 60 Hz bass burst + 1 kHz signal pushed by Loud (+3 dB) + Bass EQ
        short[] pcm = new short[rate * 2];
        for (int f = 0; f < rate; f++) {
            double v = 0.72 * Math.sin(2.0 * Math.PI * 60.0 * f / rate)
                    + 0.25 * Math.sin(2.0 * Math.PI * 1000.0 * f / rate);
            short s = (short) Math.round(Math.max(-1.0, Math.min(1.0, v)) * 32767.0);
            pcm[f * 2] = s;
            pcm[f * 2 + 1] = s;
        }
        float[] out = renderFloat(pcm, rate, 2, -2.0, loudBass);
        float maxAbs = 0f;
        float maxDiff = 0f;
        for (int i = 2; i < out.length; i += 2) {
            maxAbs = Math.max(maxAbs, Math.abs(out[i]));
            maxDiff = Math.max(maxDiff, Math.abs(out[i] - out[i - 2]));
        }
        // Strictly bounded below -0.7 dBTP with zero hard-clipping clicks
        assertTrue("Peak must stay cleanly under soft-knee ceiling, got " + maxAbs, maxAbs <= 0.92f);
        // Smooth waveform continuity (a click/discontinuity would produce a large single-sample jump)
        assertTrue("Sample-to-sample continuity must remain smooth, got maxDiff=" + maxDiff, maxDiff < 0.20f);
    }

    @Test public void audioProfileJsonMigratesLegacyPresetsAndClampsBands() throws Exception {
        org.json.JSONObject legacy = new org.json.JSONObject("{\"normalize\":false,\"eq\":\"neutro\"}");
        AudioProfile p1 = AudioProfile.fromJson(legacy);
        assertEquals("off", p1.loudnessMode);
        assertEquals("puro", p1.eqPreset);
        assertFalse(p1.hasActiveEq());

        org.json.JSONObject custom = new org.json.JSONObject(
                "{\"loudnessMode\":\"loud\",\"eq\":\"personalizado\",\"eqBands\":[18,-20,3.5],\"crossfeed\":true}");
        AudioProfile p2 = AudioProfile.fromJson(custom);
        assertEquals("loud", p2.loudnessMode);
        assertEquals(9.0, p2.eqBands[0], 1e-6);
        assertEquals(-9.0, p2.eqBands[1], 1e-6);
        assertEquals(3.5, p2.eqBands[2], 1e-6);
        assertTrue(p2.crossfeed);
        assertEquals(p2, AudioProfile.fromJson(p2.toJson()));
    }

    @Test public void customAudioProcessorChainAvoids16BitOnlyProcessorsAndOutputsFloat32() throws Exception {
        // Proves the root cause & fix: DefaultAudioProcessorChain appends 16-bit-only
        // SilenceSkipping/Sonic processors that reject ENCODING_PCM_FLOAT, whereas
        // MusicRenderers.createAudioProcessorChain runs cleanly in Media3's pipeline.
        MusicAudioProcessor broken = new MusicAudioProcessor(true, AudioProfile.DEFAULT);
        androidx.media3.exoplayer.audio.DefaultAudioSink.DefaultAudioProcessorChain defaultChain =
                new androidx.media3.exoplayer.audio.DefaultAudioSink.DefaultAudioProcessorChain(broken);
        androidx.media3.common.audio.AudioProcessingPipeline brokenPipeline =
                new androidx.media3.common.audio.AudioProcessingPipeline(
                        com.google.common.collect.ImmutableList.copyOf(defaultChain.getAudioProcessors()));
        try {
            brokenPipeline.configure(new androidx.media3.common.audio.AudioProcessor.AudioFormat(
                    48000, 2, androidx.media3.common.C.ENCODING_PCM_16BIT));
            fail("Expected Media3 DefaultAudioProcessorChain to reject float output from custom processor");
        } catch (androidx.media3.common.audio.AudioProcessor.UnhandledAudioFormatException expected) {
            // Expected: SonicAudioProcessor / SilenceSkippingAudioProcessor require PCM_16BIT.
        }

        MusicAudioProcessor processor = new MusicAudioProcessor(true, AudioProfile.DEFAULT);
        androidx.media3.common.audio.AudioProcessorChain customChain = MusicRenderers.createAudioProcessorChain(processor);
        assertEquals(1, customChain.getAudioProcessors().length);
        assertEquals(androidx.media3.common.PlaybackParameters.DEFAULT,
                customChain.applyPlaybackParameters(new androidx.media3.common.PlaybackParameters(1.5f)));
        assertFalse(customChain.applySkipSilenceEnabled(true));
        assertEquals(12345L, customChain.getMediaDuration(12345L));
        assertEquals(0L, customChain.getSkippedOutputFrameCount());

        com.google.common.collect.ImmutableList.Builder<androidx.media3.common.audio.AudioProcessor> builder =
                com.google.common.collect.ImmutableList.builder();
        builder.add(new androidx.media3.common.audio.ToInt16PcmAudioProcessor());
        builder.add(customChain.getAudioProcessors());
        androidx.media3.common.audio.AudioProcessingPipeline fixedPipeline =
                new androidx.media3.common.audio.AudioProcessingPipeline(builder.build());
        for (int rate : new int[]{44100, 48000}) {
            androidx.media3.common.audio.AudioProcessor.AudioFormat out = fixedPipeline.configure(
                    new androidx.media3.common.audio.AudioProcessor.AudioFormat(
                            rate, 2, androidx.media3.common.C.ENCODING_PCM_16BIT));
            assertEquals(androidx.media3.common.C.ENCODING_PCM_FLOAT, out.encoding);
            assertEquals(rate, out.sampleRate);
            assertEquals(2, out.channelCount);
            fixedPipeline.flush();
            assertTrue(fixedPipeline.isOperational());
            fixedPipeline.reset();
        }
    }

    @Test public void audioProcessingPipelineConfiguresFloatOutputWithCustomChain() throws Exception {
        // Reproduces Media3 DefaultAudioSink's exact AudioProcessingPipeline with MusicRenderers' chain.
        MusicAudioProcessor processor = new MusicAudioProcessor(true, AudioProfile.DEFAULT);
        androidx.media3.common.audio.AudioProcessingPipeline pipeline =
                new androidx.media3.common.audio.AudioProcessingPipeline(
                        com.google.common.collect.ImmutableList.of(processor));
        for (int rate : new int[]{44100, 48000}) {
            androidx.media3.common.audio.AudioProcessor.AudioFormat out = pipeline.configure(
                    new androidx.media3.common.audio.AudioProcessor.AudioFormat(
                            rate, 2, androidx.media3.common.C.ENCODING_PCM_16BIT));
            assertEquals(androidx.media3.common.C.ENCODING_PCM_FLOAT, out.encoding);
            assertEquals(rate, out.sampleRate);
            assertEquals(2, out.channelCount);
            pipeline.flush();
            assertTrue(pipeline.isOperational());
            short[] pcm = sineFreq(rate, 960, 1000, 0.3, false);
            ByteBuffer in = buffer(pcm.length * 2);
            in.asShortBuffer().put(pcm);
            pipeline.queueInput(in);
            pipeline.queueEndOfStream();
            int totalBytes = 0;
            while (!pipeline.isEnded()) {
                ByteBuffer chunk = pipeline.getOutput();
                totalBytes += chunk.remaining();
                chunk.position(chunk.limit());
            }
            assertEquals(pcm.length * 4, totalBytes);
            pipeline.reset();
        }
    }
}
