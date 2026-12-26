package com.clupai.monocode.core

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

internal const val TEST_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

internal const val DESCRIPTOR = """{"protocolVersion":1,"environmentId":"env-1","name":"Mac.local","platform":"darwin","boot":{"bootId":"boot-1","startedAt":123},"providers":["codex","claude"],"capabilities":["sessions"]}"""

internal const val MODEL_CATALOG = """{
    "models": {
        "codex": [{
            "id": "codex:fake-codex", "harness": "codex", "name": "Fake Codex", "nativeId": "fake-codex",
            "settings": [{
                "id": "reasoningEffort", "label": "Reasoning", "kind": "select", "value": "medium",
                "options": [{"value":"low","label":"Low"},{"value":"medium","label":"Medium"},{"value":"high","label":"High"}]
            }]
        }],
        "claude": [{
            "id": "claude:fake-claude", "harness": "claude", "name": "fake-claude",
            "settings": [{
                "id": "effort", "label": "Reasoning", "kind": "select", "value": "high",
                "options": [{"value":"low","label":"Low"},{"value":"medium","label":"Medium"},{"value":"high","label":"High"},{"value":"xhigh","label":"Extra High"},{"value":"max","label":"Max"}]
            }]
        }],
        "grok": [{"id":"grok:grok-4.7","harness":"grok","name":"Grok 4.7","settings":[],"contextWindow":200000}]
    },
    "errors": {"cursor":"cursor-agent not found"}
}"""

internal fun snapshot(revision: Long = 1, text: String = "hello"): String
{
    return """{"kind":"snapshot","value":{"projectId":"p","revision":$revision,"runId":"run-1","status":"running","updatedAt":123,"session":{"id":"s","title":"Chat","harness":"claude","model":"opus","busy":true,"context":{"used":170},"blocks":[{"id":"a","role":"user","text":${JsonPrimitive(text)}}]}}}"""
}

internal fun delta(base: Long = 1, revision: Long = 2): String
{
    return """{"kind":"delta","base":$base,"value":{"projectId":"p","revision":$revision,"runId":"run-2","status":"idle","updatedAt":456,"session":{"id":"s","title":"Updated","harness":"claude","model":"opus"}},"blockIds":["a","b"],"blocks":[{"id":"b","role":"assistant","text":"Done"}]}"""
}

internal fun watchResult(revision: Long = 1, changed: String = "[]", bootId: String = "boot-1"): String
{
    return """{"bootId":"$bootId","listRevision":$revision,"changed":$changed,"timedOut":false}"""
}

internal fun session(revision: Long = 1, blocks: List<Block> = listOf(Block("a", "user", "hello"))): HostSession
{
    return HostSession(SessionMeta("s"), blocks, "p", revision, "run-1", "running", 123)
}

internal fun result(value: String): String
{
    return """{"result":$value}"""
}

internal fun chunk(data: String): String
{
    return buildJsonObject { put("data", data) }.toString()
}

internal fun parseObject(text: String): JsonObject
{
    return HostJson.parseToJsonElement(text) as JsonObject
}

internal fun JsonObject.params(): JsonObject
{
    return getValue("params") as JsonObject
}

internal fun json(value: String): JsonElement
{
    return HostJson.parseToJsonElement(value)
}
