package com.clupai.monocode.model

import com.clupai.monocode.core.Block
import com.clupai.monocode.core.HostSession

/** Compare here so only changed blocks cross the Swift collection bridge. Null requests a full build. */
fun HostSession.changedBlocks(previous: HostSession): List<Block>?
{
    if (runId != previous.runId || blocks.size != previous.blocks.size) {
        return null
    }
    val changed = mutableListOf<Block>()
    for (i in blocks.indices) {
        val old = previous.blocks[i]
        val block = blocks[i]
        if (old === block || old == block) {
            continue
        }
        if (old.id != block.id || old.internal != block.internal) {
            return null
        }
        if (!block.internal) {
            changed.add(block)
        }
    }
    return changed
}
