package com.clupai.monocode.model

import com.clupai.monocode.core.Block

/** Preserve unknown roles on the wire while giving Swift an exhaustive switch. */
enum class BlockRole
{
    User, Assistant, Image, Reasoning, Tool, Approval, Tasks, Plan, System, Handoff, Other
}

private val roles = BlockRole.entries.associateBy { it.name.lowercase() }

val Block.kind: BlockRole
    get() = roles[role] ?: BlockRole.Other
