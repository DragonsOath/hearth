package com.dragonsoath.hearthcamera.core

import java.net.URI

/**
 * An invite to a Shared Vault folder: the invite page's own address (where the app accepts it)
 * and the one-time token. It arrives as hearthcamera://<address>/join/<token> from the invite
 * page's button, or as the https link itself when the person pastes or scans it.
 */
data class Invite(val origin: String, val token: String) {
    val host: String get() = URI(origin).host
    val acceptUrl: String get() = "$origin/join/$token/accept"
    val infoUrl: String get() = "$origin/join/$token"
}

object Invites {
    const val SCHEME = "hearthcamera"
    private val TOKEN = Regex("^[A-Za-z0-9_-]{43}$")
    private val HOST = Regex("^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$")

    /**
     * The invite in a link, or null when it isn't one. Only https addresses (and the app's own
     * scheme, which means https): an invite never travels in the clear. [allowPlain] lets a
     * development build reach a test server on the home network.
     */
    fun parse(raw: String, allowPlain: Boolean = false): Invite? {
        val text = raw.trim().substringAfterLast(' ').trimEnd('.', ',', ')', '"', '\'')
        val uri = runCatching { URI(text) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        val web = when (scheme) {
            SCHEME, "https" -> "https"
            "http" -> if (allowPlain) "http" else return null
            else -> return null
        }
        val host = uri.host?.lowercase() ?: return null
        if (!HOST.matches(host) && !(allowPlain && isAddress(host))) return null
        val parts = (uri.rawPath ?: "").trim('/').split('/')
        if (parts.size != 2 || parts[0] != "join" || !TOKEN.matches(parts[1])) return null
        val port = if (uri.port in 1..65535 && scheme != SCHEME) ":${uri.port}" else ""
        return Invite("$web://$host$port", parts[1])
    }

    private fun isAddress(host: String) = Regex("^\\d{1,3}(\\.\\d{1,3}){3}$").matches(host)
}
