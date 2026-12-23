package com.clupai.monocode.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.tooling.preview.Preview
import com.clupai.monocode.model.FakePhoneModel
import com.clupai.monocode.model.Screen

@Preview(showBackground = true, backgroundColor = 0xFF171717)
@Composable
private fun PairScreenPreview()
{
    MonoTheme {
        PairScreen(model = FakePhoneModel(initialScreen = Screen.Pair))
    }
}

@Preview(showBackground = true, backgroundColor = 0xFF171717)
@Composable
private fun RecallScreenPreview()
{
    MonoTheme {
        RecallScreen(model = FakePhoneModel(initialScreen = Screen.Recall))
    }
}

@Preview(showBackground = true, backgroundColor = 0xFF171717)
@Composable
private fun ProjectsScreenPreview()
{
    MonoTheme {
        ProjectsScreen(model = FakePhoneModel(initialScreen = Screen.Projects))
    }
}

@Preview(showBackground = true, backgroundColor = 0xFF171717)
@Composable
private fun SessionsScreenPreview()
{
    val model = FakePhoneModel()
    val project = model.projects.value!!.first()
    MonoTheme {
        SessionsScreen(model = model, project = project)
    }
}

@Preview(showBackground = true, backgroundColor = 0xFF171717)
@Composable
private fun NewSessionSheetPreview()
{
    val model = FakePhoneModel()
    val project = model.projects.value!!.first()
    model.openProject(project)
    model.openNewSession()
    val state = model.newSession.value!!
    MonoTheme {
        NewSessionSheet(model = model, state = state)
    }
}

@Preview(showBackground = true, backgroundColor = 0xFF171717)
@Composable
private fun ChatScreenPreview()
{
    val screen = Screen.Chat(
        projectId = "proj-monocode",
        sessionId = "sess-1",
        title = "Build native Android phone screens",
    )
    MonoTheme {
        ChatScreen(
            model = FakePhoneModel(initialScreen = screen),
            screen = screen,
        )
    }
}
