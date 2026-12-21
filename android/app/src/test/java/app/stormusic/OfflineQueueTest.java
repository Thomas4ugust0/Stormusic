package app.stormusic;

import org.junit.Test;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.Set;
import static org.junit.Assert.assertEquals;

public final class OfflineQueueTest {
    @Test public void removesStreamingTracksAndExtendsFromCompleteDownloads() {
        var queued = Arrays.asList("stream", "queued", "heard");
        var downloaded = new LinkedHashSet<>(Arrays.asList("new", "queued", "heard", "current", "previous", "disliked"));
        assertEquals(Arrays.asList("queued", "new"), OfflineQueue.upcoming(queued, downloaded,
            Set.of("current", "previous"), id -> !id.equals("heard") && !id.equals("disliked")));
    }

    @Test public void emptyQueueUsesAllEligibleDownloadsInLibraryOrder() {
        var downloaded = new LinkedHashSet<>(Arrays.asList("first", "second", "third"));
        assertEquals(Arrays.asList("first", "third"), OfflineQueue.upcoming(
            java.util.Collections.emptyList(), downloaded, Set.of(), id -> !id.equals("second")));
    }
}
