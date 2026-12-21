package app.stormusic;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;

final class OfflineQueue {
    static List<String> upcoming(List<String> queued, Set<String> downloaded, Set<String> previous,
            Predicate<String> eligible) {
        Set<String> result = new LinkedHashSet<>();
        for (String id : queued) {
            if (downloaded.contains(id)) result.add(id);
        }
        result.addAll(downloaded);
        result.removeAll(previous);
        result.removeIf(id -> !eligible.test(id));
        return new ArrayList<>(result);
    }
}
