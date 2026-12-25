package com.dragonsoath.hearth

import java.net.URI
import java.net.URLDecoder

/**
 * The addresses this app can reach a Hearth at, and which to use. A Hearth has a home address
 * (its PC on the home network), often a Tailscale address, and sometimes an internet address.
 * A device is signed in with a code, and the Request line runs, only at home or over Tailscale,
 * so the app prefers those and keeps the others it was told about, to switch to with one tap
 * instead of the owner clearing the app's data and typing an address.
 *
 * Plain Kotlin with no Android in it, so it is unit tested.
 */
object Addresses {
    /** What a QR code from Add a device holds. */
    data class PairLink(val origin: String, val code: String, val others: List<String>)

    /** What was typed or scanned as an address, as an origin ("http://" added when left out). */
    fun origin(typed: String): String? {
        val t = typed.trim()
        if (t.isEmpty()) return null
        val a = if (t.startsWith("http://") || t.startsWith("https://")) t else "http://$t"
        return try {
            val u = URI(a)
            val host = u.host ?: return null
            if (host.isBlank()) return null
            val h = if (host.contains(":") && !host.startsWith("[")) "[$host]" else host
            "${u.scheme}://$h${if (u.port > 0) ":${u.port}" else ""}"
        } catch (_: Exception) {
            null
        }
    }

    private fun query(u: URI): Map<String, String> =
        (u.rawQuery ?: "").split("&").filter { it.contains("=") }.associate {
            val (k, v) = it.split("=", limit = 2)
            URLDecoder.decode(k, "UTF-8") to URLDecoder.decode(v, "UTF-8")
        }

    /**
     * A QR code's link: your Hearth's address, the one-time code, and (in `alt`) the other
     * addresses that Hearth answers at. Null: not a Hearth sign-in link.
     */
    fun parsePairLink(text: String): PairLink? = try {
        val u = URI(text.trim())
        val q = query(u)
        val code = q["code"]
        val base = origin("${u.scheme}://${u.rawAuthority}")
        if ((u.scheme == "http" || u.scheme == "https") && u.path == "/pair" && !code.isNullOrBlank() && base != null)
            PairLink(
                base,
                code,
                (q["alt"] ?: "").split(",").mapNotNull { origin(it) }.filter { it != base }.distinct().take(6),
            )
        else null
    } catch (_: Exception) {
        null
    }

    private fun host(origin: String): String = try { URI(origin).host ?: "" } catch (_: Exception) { "" }

    /**
     * Where an address is: "home" (the home network: a private address, a bare name, .local,
     * .lan, .home), "tailscale" (100.64 to 100.127, or a .ts.net name), or "internet".
     */
    fun kind(origin: String): String {
        val h = host(origin).lowercase().trim('[', ']')
        if (h.endsWith(".ts.net")) return "tailscale"
        val p = h.split(".").mapNotNull { it.toIntOrNull() }
        if (p.size == 4 && h.split(".").size == 4) {
            if (p[0] == 100 && p[1] in 64..127) return "tailscale"
            if (p[0] == 10 || p[0] == 127 || (p[0] == 192 && p[1] == 168) ||
                (p[0] == 172 && p[1] in 16..31) || (p[0] == 169 && p[1] == 254)
            ) return "home"
            return "internet"
        }
        if (h == "localhost" || !h.contains(".") || h.endsWith(".local") || h.endsWith(".lan") ||
            h.endsWith(".home") || h.endsWith(".internal") || h.endsWith(".home.arpa")
        ) return "home"
        // IPv6 kept inside the house or the tailnet.
        if (h.startsWith("fd") || h.startsWith("fe80")) return "home"
        return "internet"
    }

    /** The order to try addresses in: home, then Tailscale, then the rest. Each once. */
    fun inOrder(candidates: List<String>): List<String> {
        val rank = mapOf("home" to 0, "tailscale" to 1, "internet" to 2)
        return candidates.mapNotNull { origin(it) }.distinct().sortedBy { rank[kind(it)] ?: 3 }
    }

    /** Only the addresses a device can be signed in at, and the Request line can run at. */
    fun homeOnes(candidates: List<String>): List<String> = inOrder(candidates).filter { kind(it) != "internet" }

    /**
     * The first address that answers, tried in order ([answers] asks the Hearth there whether it
     * is up). Null: none did (the phone is away from home with Tailscale off).
     */
    fun firstReachable(candidates: List<String>, answers: (String) -> Boolean): String? =
        candidates.firstOrNull { try { answers(it) } catch (_: Exception) { false } }

    /** A saved list of addresses, as text and back. */
    fun join(list: List<String>): String = list.joinToString("\n")
    fun split(saved: String?): List<String> =
        (saved ?: "").split("\n", ",").mapNotNull { origin(it) }.distinct()
}
