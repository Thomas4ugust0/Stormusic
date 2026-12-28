package app.stormusic;

import org.junit.Test;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public final class SongCooldownTest {
    @Test public void normalizesArtistPrefixedOfficialVideosAndVevoChannels() {
        String topic = PlaybackService.normalizeSongKey("Espresso", "Sabrina Carpenter");
        String video = PlaybackService.normalizeSongKey("Sabrina Carpenter - Espresso (Official Video)", "Sabrina Carpenter");
        String vevo = PlaybackService.normalizeSongKey("Sabrina Carpenter - Espresso", "SabrinaCarpenterVEVO");
        String spedUp = PlaybackService.normalizeSongKey("Espresso (Sped Up)", "Sabrina Carpenter");
        String generic = PlaybackService.normalizeSongKey("Espresso", "Artista");
        String taste = PlaybackService.normalizeSongKey("Sabrina Carpenter - Taste (Official Video)", "Sabrina Carpenter");

        assertEquals("sabrinacarpenter::espresso", topic);
        assertEquals("sabrinacarpenter::espresso", video);
        assertEquals("sabrinacarpenter::espresso", vevo);
        assertEquals("sabrinacarpenter::espresso", spedUp);
        assertEquals("::espresso", generic);
        assertEquals("sabrinacarpenter::taste", taste);

        assertTrue(PlaybackService.sameSongKeys(topic, video));
        assertTrue(PlaybackService.sameSongKeys(topic, vevo));
        assertTrue(PlaybackService.sameSongKeys(topic, spedUp));
        assertTrue(PlaybackService.sameSongKeys(topic, generic));
        assertFalse(PlaybackService.sameSongKeys(video, taste));
    }

    @Test public void matchesRemastersAcrossTopicAndStandardChannels() {
        String a = PlaybackService.normalizeSongKey("Master of Puppets (Remastered)", "Metallica");
        String b = PlaybackService.normalizeSongKey("Metallica - Master of Puppets - 2017 Remaster", "Metallica - Topic");
        assertTrue(PlaybackService.sameSongKeys(a, b));
    }
}
