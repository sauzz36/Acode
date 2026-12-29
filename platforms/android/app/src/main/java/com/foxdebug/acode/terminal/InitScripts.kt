package com.foxdebug.acode.terminal

import android.content.Context
import java.io.File

object InitScripts {
    private val scriptNames = listOf("init-sandbox.sh", "init-void.sh")

    @JvmStatic
    fun refresh(context: Context) {
        val filesDir = context.filesDir
        for (name in scriptNames) {
            try {
                val asset = context.assets.open(name).use { it.readBytes() }
                val target = File(filesDir, name)
                if (target.isFile && target.readBytes().contentEquals(asset)) continue
                val tmp = File(filesDir, "$name.tmp")
                tmp.writeBytes(asset)
                if (!tmp.renameTo(target)) {
                    target.writeBytes(asset)
                    tmp.delete()
                }
            } catch (e: Exception) {
                // Fall back to whatever copy already exists in filesDir.
            }
        }
    }
}
