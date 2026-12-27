package com.dragonsoath.hearth.requestline

/**
 * The Request line's rules on the phone (docs/design/TEXT_REQUESTS.md in the Hearth repository):
 * which incoming texts leave this phone for the owner's Hearth, and which never do. Plain Kotlin
 * with no Android in it, so every rule is unit tested.
 *
 * The phone decides first, so private conversations stay on it:
 * - Off: nothing leaves.
 * - Short codes and senders with a name (banks, sign-in codes, carriers) never leave.
 * - A number the owner blocked never leaves.
 * - A phone just for requests ("line"): every text from a person's number goes to Hearth.
 * - The owner's own phone ("own"): from someone on the list, only a text with a request word in
 *   it; from anyone else, only a plain ask that names something to watch. A short reply from
 *   someone Ember just asked a question also goes: it is the answer.
 *
 * Hearth applies its own, stricter rules to whatever arrives.
 */
object Rules {
    /** What Hearth told the phone last time (kept between restarts). */
    data class Config(
        val enabled: Boolean = false,
        /** "line": a phone just for requests. "own": the owner's everyday phone. */
        val mode: String = "own",
        val allowed: List<String> = emptyList(),
        val blocked: List<String> = emptyList(),
        val hints: List<String> = emptyList(),
        /** The people on the list by name, to put a number to a notification's sender. */
        val people: List<Chat.Person> = emptyList(),
        /**
         * Numbers Ember asked a question and is waiting on: their next text is the answer ("2",
         * "the 2021 one"), which has no request word in it.
         */
        val answering: List<String> = emptyList(),
    )

    /** Only the digits of a number. */
    fun digits(raw: String): String = raw.filter { it.isDigit() }

    /** A number a person can text from: 7 to 15 digits, and no letters (a sender's name). */
    fun isPersonNumber(raw: String): Boolean {
        if (raw.any { it.isLetter() }) return false
        val n = digits(raw)
        return n.length in 7..15
    }

    /**
     * Whether two numbers are the same phone. Carriers hand over a number with or without its
     * country code, so the last ten digits decide when both are at least that long.
     */
    fun samePhone(a: String, b: String): Boolean {
        val x = digits(a)
        val y = digits(b)
        if (x.isEmpty() || y.isEmpty()) return false
        if (x == y) return true
        return x.length >= 10 && y.length >= 10 && x.takeLast(10) == y.takeLast(10)
    }

    private fun words(body: String): Set<String> =
        body.lowercase().split(Regex("[^a-z0-9']+")).filter { it.isNotEmpty() }.toSet()

    /** A text with one of Hearth's request words in it, as a whole word. */
    fun hasHint(body: String, hints: List<String>): Boolean {
        val w = words(body)
        return hints.any { it.lowercase() in w }
    }

    private val ASKING = Regex(
        "\\b(can|could|would|will)\\s+(you|u|ya|we|i)\\b.*\\b(get|add|download|grab|find|request|put|have|watch)\\b" +
            "|\\b(do|did)\\s+(you|u)\\s+(have|got)\\b" +
            "|\\b(i|we)\\s+(want|wanna|need|would like|would love)\\b" +
            "|^\\s*(please\\s+)?(add|get|download|request|requesting|looking for)\\b",
    )
    private val WATCHABLE = setOf(
        "movie", "movies", "film", "show", "series", "season", "seasons", "episode", "episodes",
        "anime", "documentary", "plex", "jellyfin", "emby",
    )

    /** A plain ask that names something to watch: "can you get the movie Dune". */
    fun plainAsk(body: String): Boolean {
        val lower = body.lowercase()
        return body.length <= 240 && ASKING.containsMatchIn(lower) && words(lower).any { it in WATCHABLE }
    }

    /** The longest text read as the answer to Ember's question ("the 2021 one", a title). */
    const val ANSWER_MAX = 120

    /** Whether this text goes to Hearth. Everything else stays on the phone, unread by Hearth. */
    fun shouldForward(from: String, body: String, config: Config): Boolean {
        if (!config.enabled) return false
        if (body.isBlank() || !isPersonNumber(from)) return false
        if (config.blocked.any { samePhone(it, from) }) return false
        if (config.mode == "line") return true
        if (body.length <= ANSWER_MAX && config.answering.any { samePhone(it, from) }) return true
        return if (config.allowed.any { samePhone(it, from) }) hasHint(body, config.hints)
        else plainAsk(body)
    }
}
