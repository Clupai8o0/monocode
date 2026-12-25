package com.clupai.monocode.ui

import com.clupai.monocode.core.ChatRequest
import com.clupai.monocode.core.ChatRow
import com.clupai.monocode.core.HostProject
import com.clupai.monocode.core.Link
import com.clupai.monocode.core.Question
import com.clupai.monocode.model.FeedChat
import com.clupai.monocode.model.FeedMachine
import com.clupai.monocode.model.FeedProject

internal fun project(name: String = "monocode", cwd: String = "/work/monocode", id: String = "p1") = HostProject(id, cwd, name)

internal fun chat(row: ChatRow, project: HostProject? = project(), machine: String = "Mac", machineId: String = "m1") =
    FeedChat(machineId, machine, project, row, finished = false, offline = false, answering = false)

internal fun row(
    harness: String = "claude",
    status: String = "idle",
    needsInput: Boolean = false,
    draft: Boolean = false,
    line: String = "",
    request: ChatRequest? = null,
) = ChatRow(
    "s1", "p1", harness = harness, status = status, needsInput = needsInput, draft = draft, line = line, request = request,
)

internal fun request(
    kind: String = "question",
    title: String = "",
    cut: Boolean = false,
    question: Question? = null,
    count: Int = 1,
) = ChatRequest(kind, "run", 1, title = title, cut = cut, question = question, count = count)

internal fun question(id: String = "q1", prompt: String = "Which?", multi: Boolean = false, header: String? = null) =
    Question(id, header, prompt, multiSelect = multi)

internal fun machine(name: String = "Mac", link: Link = Link.Online, outdated: Boolean = false, id: String = name) =
    FeedMachine(id, name, link, outdated, loaded = true)

internal fun feedProject(machineId: String, name: String, id: String) =
    FeedProject(machineId, machineId, project(name, "/work/$id", id), offline = false, needsYou = 0, working = 0)
