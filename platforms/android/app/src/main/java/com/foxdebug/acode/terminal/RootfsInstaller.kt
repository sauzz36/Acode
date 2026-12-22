package com.foxdebug.acode.terminal

import com.foxdebug.acode.runtime.Callback
import com.foxdebug.acode.runtime.Service
import org.json.JSONArray
import org.tukaani.xz.XZInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.security.MessageDigest

/**
 * Verifies and decompresses the downloaded Void Linux rootfs archive.
 * Android has no xz binary, so the .tar.xz is verified (SHA-256) and
 * decompressed to a plain .tar here; the host tar extracts it afterwards.
 */
class RootfsInstaller : Service() {
    override fun execute(action: String, args: JSONArray, callback: Callback): Boolean {
        if (action != "prepare") {
            callback.error("Unknown action: $action")
            return false
        }

        val archive = File(args.getString(0))
        val tar = File(args.getString(1))
        val expectedSha256 = args.getString(2)

        val pool = host?.threadPool
        if (pool == null) {
            callback.error("Thread pool is not available")
            return false
        }

        pool.execute {
            try {
                prepare(archive, tar, expectedSha256)
                callback.success("ok")
            } catch (error: Exception) {
                callback.error(error.message ?: error.toString())
            }
        }
        return true
    }

    private fun prepare(archive: File, tar: File, expectedSha256: String) {
        verifySha256(archive, expectedSha256)
        decompress(archive, tar)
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

    private fun decompress(archive: File, tar: File) {
        FileOutputStream(tar).use { output ->
            XZInputStream(FileInputStream(archive).buffered()).use { input ->
                val buffer = ByteArray(BUFFER_SIZE)
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    output.write(buffer, 0, read)
                }
            }
        }
    }

    private companion object {
        const val BUFFER_SIZE = 1 shl 16
    }
}
