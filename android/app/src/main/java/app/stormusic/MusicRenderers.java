package app.stormusic;

import android.content.Context;
import android.os.Handler;
import android.util.LruCache;
import androidx.media3.common.Format;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Timeline;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.audio.AudioProcessorChain;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlaybackException;
import androidx.media3.exoplayer.Renderer;
import androidx.media3.exoplayer.audio.AudioOffloadSupport;
import androidx.media3.exoplayer.audio.AudioRendererEventListener;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.DefaultAudioSink;
import androidx.media3.exoplayer.audio.ForwardingAudioSink;
import androidx.media3.exoplayer.audio.MediaCodecAudioRenderer;
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector;
import androidx.media3.exoplayer.source.MediaSource.MediaPeriodId;
import org.json.JSONObject;
import java.util.ArrayList;

@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
final class MusicRenderers extends DefaultRenderersFactory {
    static final class SourceMeta {
        final double loudnessDb;
        final String codec;
        final int bitrate;
        final int sampleRate;
        final String source;

        SourceMeta(double loudnessDb, String codec, int bitrate, int sampleRate, String source) {
            this.loudnessDb = loudnessDb;
            this.codec = codec == null ? "" : codec;
            this.bitrate = Math.max(0, bitrate);
            this.sampleRate = Math.max(0, sampleRate);
            this.source = source == null ? "" : source;
        }
    }

    private final LruCache<String, SourceMeta> sourceMeta = new LruCache<>(100);
    private final MusicAudioProcessor processor;
    private volatile SourceMeta activeMeta;

    MusicRenderers(Context context) {
        this(context, AudioProfile.DEFAULT);
    }

    MusicRenderers(Context context, AudioProfile initialProfile) {
        super(context);
        this.processor = new MusicAudioProcessor(true, initialProfile);
    }

    void setAudioProfile(AudioProfile profile) {
        processor.setProfile(profile);
    }

    void rememberLevel(String id, double loudnessDb) {
        rememberSourceInfo(id, loudnessDb, "", 0, 0, "");
    }

    void rememberSourceInfo(String id, double loudnessDb, String codec, int bitrate, int sampleRate, String source) {
        sourceMeta.put(id, new SourceMeta(loudnessDb, codec, bitrate, sampleRate, source));
    }

    JSONObject activeQualityJson(String currentTrackId) {
        SourceMeta meta = currentTrackId != null && !currentTrackId.isEmpty() ? sourceMeta.get(currentTrackId) : null;
        if (meta == null) meta = activeMeta;
        if (meta == null) return null;
        JSONObject out = new JSONObject();
        try {
            int rate = processor.activeSampleRate();
            if (rate <= 0) rate = meta.sampleRate;
            if (!meta.codec.isEmpty()) out.put("codec", meta.codec);
            if (meta.bitrate > 0) out.put("bitrate", meta.bitrate);
            if (rate > 0) out.put("sampleRate", rate);
            if (!meta.source.isEmpty()) out.put("source", meta.source);
            out.put("floatOutput", processor.isFloatOutputActive());
            out.put("bitDepth", processor.isFloatOutputActive() ? 32 : 16);
            if (Double.isFinite(meta.loudnessDb)) out.put("loudnessDb", meta.loudnessDb);
        } catch (Exception ignored) { }
        return out;
    }

    static AudioProcessorChain createAudioProcessorChain(MusicAudioProcessor processor) {
        // Dedicated AudioProcessorChain without Media3's 16-bit-only Sonic/SilenceSkipping
        // processors so MusicAudioProcessor can safely output 32-bit float PCM directly to AudioTrack.
        return new AudioProcessorChain() {
            @Override public AudioProcessor[] getAudioProcessors() {
                return new AudioProcessor[]{processor};
            }
            @Override public PlaybackParameters applyPlaybackParameters(PlaybackParameters playbackParameters) {
                return PlaybackParameters.DEFAULT;
            }
            @Override public boolean applySkipSilenceEnabled(boolean skipSilenceEnabled) {
                return false;
            }
            @Override public long getMediaDuration(long playoutDuration) {
                return playoutDuration;
            }
            @Override public long getSkippedOutputFrameCount() {
                return 0;
            }
        };
    }

    @Override protected AudioSink buildAudioSink(Context context, boolean enableFloatOutput, boolean enablePlaybackParams) {
        AudioSink sink = new DefaultAudioSink.Builder(context)
                .setEnableFloatOutput(true)
                .setAudioProcessorChain(createAudioProcessorChain(processor))
                .build();
        // Encoded passthrough or hardware offload would skip the 64-bit DSP & true-peak limiter.
        return new ForwardingAudioSink(sink) {
            @Override public int getFormatSupport(Format format) {
                return MimeTypes.AUDIO_RAW.equals(format.sampleMimeType) ? super.getFormatSupport(format) : SINK_FORMAT_UNSUPPORTED;
            }
            @Override public boolean supportsFormat(Format format) {
                return getFormatSupport(format) != SINK_FORMAT_UNSUPPORTED;
            }
            @Override public AudioOffloadSupport getFormatOffloadSupport(Format format) {
                return AudioOffloadSupport.DEFAULT_UNSUPPORTED;
            }
        };
    }

    @Override protected void buildAudioRenderers(Context context, int mode, MediaCodecSelector codecs, boolean fallback,
            AudioSink sink, Handler handler, AudioRendererEventListener events, ArrayList<Renderer> out) {
        out.add(new MediaCodecAudioRenderer(context, getCodecAdapterFactory(), codecs, fallback, handler, events, sink) {
            private final LruCache<Long, SourceMeta> streamMeta = new LruCache<>(32);

            @Override protected void onStreamChanged(Format[] formats, long startUs, long offsetUs, MediaPeriodId id)
                    throws ExoPlaybackException {
                Timeline timeline = getTimeline();
                SourceMeta meta = null;
                int index = timeline.getIndexOfPeriod(id.periodUid);
                if (index >= 0) {
                    int window = timeline.getPeriod(index, new Timeline.Period()).windowIndex;
                    meta = sourceMeta.get(timeline.getWindow(window, new Timeline.Window()).mediaItem.mediaId);
                }
                if (meta == null) meta = new SourceMeta(Double.NaN, "", 0, 0, "");
                streamMeta.put(offsetUs, meta);
                super.onStreamChanged(formats, startUs, offsetUs, id);
            }

            @Override protected void onOutputStreamOffsetUsChanged(long offsetUs) {
                // The next decoder input can be prefetched while old PCM is still being rendered.
                SourceMeta meta = streamMeta.get(offsetUs);
                activeMeta = meta;
                processor.beginStream(meta == null ? Double.NaN : meta.loudnessDb);
                super.onOutputStreamOffsetUsChanged(offsetUs);
            }
        });
    }
}
