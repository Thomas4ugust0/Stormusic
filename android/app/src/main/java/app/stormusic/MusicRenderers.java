package app.stormusic;

import android.content.Context;
import android.os.Handler;
import android.util.LruCache;
import androidx.media3.common.Format;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.Timeline;
import androidx.media3.common.audio.AudioProcessor;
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
import java.util.ArrayList;

@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
final class MusicRenderers extends DefaultRenderersFactory {
    private final LruCache<String, Double> sourceLevels = new LruCache<>(100);
    private final MusicAudioProcessor processor = new MusicAudioProcessor();

    MusicRenderers(Context context) { super(context); }

    void rememberLevel(String id, double loudnessDb) { sourceLevels.put(id, loudnessDb); }

    @Override protected AudioSink buildAudioSink(Context context, boolean enableFloatOutput, boolean enablePlaybackParams) {
        AudioSink sink = new DefaultAudioSink.Builder(context)
                .setAudioProcessors(new AudioProcessor[]{processor}).build();
        // Encoded passthrough or hardware offload would skip the PCM peak limiter.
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
            private final LruCache<Long, Double> streamLevels = new LruCache<>(32);

            @Override protected void onStreamChanged(Format[] formats, long startUs, long offsetUs, MediaPeriodId id)
                    throws ExoPlaybackException {
                Timeline timeline = getTimeline();
                Double level = null;
                int index = timeline.getIndexOfPeriod(id.periodUid);
                if (index >= 0) {
                    int window = timeline.getPeriod(index, new Timeline.Period()).windowIndex;
                    level = sourceLevels.get(timeline.getWindow(window, new Timeline.Window()).mediaItem.mediaId);
                }
                streamLevels.put(offsetUs, level == null ? Double.NaN : level);
                super.onStreamChanged(formats, startUs, offsetUs, id);
            }

            @Override protected void onOutputStreamOffsetUsChanged(long offsetUs) {
                // The next decoder input can be prefetched while old PCM is still being rendered.
                Double level = streamLevels.get(offsetUs);
                processor.beginStream(level == null ? Double.NaN : level);
                super.onOutputStreamOffsetUsChanged(offsetUs);
            }
        });
    }
}
