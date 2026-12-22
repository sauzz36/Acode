package com.foxdebug.acode.terminal

import com.foxdebug.acode.runtime.Callback
import com.foxdebug.acode.runtime.Service
import org.apache.commons.compress.archivers.tar.TarArchiveEntry
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream
import org.json.JSONArray
import org.tukaani.xz.XZInputStream
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFilePermission
import java.security.MessageDigest

/**
 * Verifies, decompresses and extracts the downloaded Void Linux rootfs.
 * Android has no xz binary and app storage denies hardlink(2), which the
 * rootfs tarball relies on, so extraction happens here: XZ is streamed
 * straight into a tar reader and hardlink entries become plain file copies.
 */
class RootfsInstaller : Service() {
    override fun execute(action: String, args: JSONArray, callback: Callback): Boolean {
        if (action != "prepare") {
            callback.error("Unknown action: $action")
            return false
        }

        val archive = File(args.getString(0))
        val destDir = File(args.getString(1))
        val expectedSha256 = args.getString(2)

        val pool = host?.threadPool
        if (pool == null) {
            callback.error("Thread pool is not available")
            return false
        }

        pool.execute {
            try {
                prepare(archive, destDir, expectedSha256)
                callback.success("ok")
            } catch (error: Exception) {
                callback.error(error.message ?: error.toString())
            }
        }
        return true
    }

    private fun prepare(archive: File, destDir: File, expectedSha256: String) {
        verifySha256(archive, expectedSha256)
        extract(archive, destDir.toPath())
    }

    private fun verifySha256(file: File, expectedSha256: String) {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buffer = ByteArray(BUFFER_SIZE)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        val actual = digest.digest().joinToString("") { "%02x".format(it) }
        if (!actual.equals(expectedSha256.trim(), ignoreCase = true)) {
            throw IllegalStateException(
                "Checksum mismatch for ${file.name}: expected $expectedSha256, got $actual"
            )
        }
    }

    private fun extract(archive: File, destDir: Path) {
        val pendingLinks = mutableListOf<Pair<Path, Path>>()
        XZInputStream(BufferedInputStream(FileInputStream(archive))).use { xz ->
            TarArchiveInputStream(xz).use { tar ->
                var entry = tar.nextTarEntry
                while (entry != null) {
                    handleEntry(tar, entry, destDir, pendingLinks)
                    entry = tar.nextTarEntry
                }
            }
        }
        resolvePendingLinks(pendingLinks)
    }

    private fun handleEntry(
        tar: TarArchiveInputStream,
        entry: TarArchiveEntry,
        destDir: Path,
        pendingLinks: MutableList<Pair<Path, Path>>
    ) {
        if (entry.isGNULongNameEntry || entry.isGNULongLinkEntry ||
            entry.isPaxGNU1XHeader || entry.isPaxGlobalHeader
        ) {
            return
        }
        val name = normalizeArchivePath(entry.name)
        if (name.isEmpty() || name.split('/').any { it == ".." }) return
        val target = destDir.resolve(name).normalize()
        if (!target.startsWith(destDir)) {
            throw IllegalStateException("Unsafe path in archive: ${entry.name}")
        }

        when {
            entry.isDirectory -> {
                Files.createDirectories(target)
                applyMode(target, entry.mode)
            }
            entry.isSymbolicLink -> {
                Files.createDirectories(target.parent)
                Files.deleteIfExists(target)
                Files.createSymbolicLink(target, Paths.get(entry.linkName))
            }
            entry.isLink -> {
                val linkTarget = destDir.resolve(normalizeArchivePath(entry.linkName)).normalize()
                if (Files.exists(linkTarget)) {
                    copyFile(linkTarget, target)
                } else {
                    pendingLinks.add(target to linkTarget)
                }
            }
            entry.isFile -> {
                Files.createDirectories(target.parent)
                FileOutputStream(target.toFile()).use { output ->
                    tar.copyTo(output)
                }
                applyMode(target, entry.mode)
            }
            else -> Unit
        }
    }

    private fun resolvePendingLinks(pending: List<Pair<Path, Path>>) {
        val remaining = pending.toMutableList()
        while (remaining.isNotEmpty()) {
            val iterator = remaining.iterator()
            var progress = false
            while (iterator.hasNext()) {
                val (link, target) = iterator.next()
                if (Files.exists(target)) {
                    Files.createDirectories(link.parent)
                    copyFile(target, link)
                    iterator.remove()
                    progress = true
                }
            }
            if (!progress) {
                throw IllegalStateException(
                    "Rootfs archive has ${remaining.size} hardlinks whose targets are missing"
                )
            }
        }
    }

    private fun copyFile(source: Path, link: Path) {
        Files.createDirectories(link.parent)
        Files.copy(source, link, StandardCopyOption.REPLACE_EXISTING)
        try {
            Files.setPosixFilePermissions(link, Files.getPosixFilePermissions(source))
        } catch (ignored: Exception) {
        }
    }

    private fun normalizeArchivePath(name: String): String {
        var result = name
        while (result.startsWith("./")) result = result.substring(2)
        return result.trimStart('/')
    }

    private fun applyMode(path: Path, mode: Int) {
        try {
            Files.setPosixFilePermissions(path, permissionsFor(mode))
        } catch (ignored: Exception) {
        }
    }

    private fun permissionsFor(mode: Int): Set<PosixFilePermission> {
        val permissions = HashSet<PosixFilePermission>()
        val bits = mode and 0o7777
        if (bits and 0o400 != 0) permissions.add(PosixFilePermission.OWNER_READ)
        if (bits and 0o200 != 0) permissions.add(PosixFilePermission.OWNER_WRITE)
        if (bits and 0o100 != 0) permissions.add(PosixFilePermission.OWNER_EXECUTE)
        if (bits and 0o040 != 0) permissions.add(PosixFilePermission.GROUP_READ)
        if (bits and 0o020 != 0) permissions.add(PosixFilePermission.GROUP_WRITE)
        if (bits and 0o010 != 0) permissions.add(PosixFilePermission.GROUP_EXECUTE)
        if (bits and 0o004 != 0) permissions.add(PosixFilePermission.OTHERS_READ)
        if (bits and 0o002 != 0) permissions.add(PosixFilePermission.OTHERS_WRITE)
        if (bits and 0o001 != 0) permissions.add(PosixFilePermission.OTHERS_EXECUTE)
        return permissions.ifEmpty {
            setOf(
                PosixFilePermission.OWNER_READ,
                PosixFilePermission.OWNER_WRITE,
                PosixFilePermission.GROUP_READ,
                PosixFilePermission.OTHERS_READ
            )
        }
    }

    private companion object {
        const val BUFFER_SIZE = 1 shl 16
    }
}
