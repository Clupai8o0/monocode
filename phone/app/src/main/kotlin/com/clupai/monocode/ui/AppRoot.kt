package com.clupai.monocode.ui

import androidx.activity.compose.BackHandler
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.model.Screen

/** Shown when the phone's keystore doesn't answer. Nothing is lost. */
@Composable
fun Locked(onRetry: () -> Unit)
{
    MonoTheme {
        Column(
            modifier = Modifier.fillMaxSize().background(Mono.Background).padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
        ) {
            Text("Can't open your saved machines right now", color = Mono.Text)
            TextButton(onClick = onRetry) { Text("Try again") }
        }
    }
}

@Composable
fun AppRoot(model: PhoneModel, onExit: () -> Unit)
{
    MonoTheme {
        val screen by model.screen.collectAsState()
        val notice by model.notice.collectAsState()
        val newSession by model.newSession.collectAsState()
        val discardRecall by model.discardRecall.collectAsState()
        val pairingConfirmation by model.pairingConfirmation.collectAsState()
        val snackbarHostState = remember { SnackbarHostState() }

        BackHandler {
            if (!model.back()) {
                onExit()
            }
        }

        LaunchedEffect(notice) {
            val message = notice ?: return@LaunchedEffect
            snackbarHostState.showSnackbar(message)
            if (model.notice.value == message) {
                model.dismissNotice()
            }
        }

        Box(
            modifier = Modifier
                .fillMaxSize()
                .semantics { testTagsAsResourceId = true }
                .background(Mono.Background),
        ) {
            when (val current = screen) {
                Screen.Pair -> PairScreen(model = model)
                Screen.Projects, Screen.Chats -> ProjectsScreen(model = model)
                Screen.Recall -> RecallScreen(model = model)
                is Screen.Sessions -> SessionsScreen(model = model, project = current.project)
                is Screen.Chat -> ChatScreen(model = model, screen = current)
            }

            if (newSession != null && screen is Screen.Sessions) {
                NewSessionSheet(model = model, state = newSession!!)
            }

            pairingConfirmation?.let { prompt ->
                AlertDialog(
                    onDismissRequest = { prompt.respond(false) },
                    title = { Text("Connect to ${prompt.name ?: "this machine"}?") },
                    text = {
                        Text("This connects your phone through ${prompt.address}. Only continue if you made this code or link yourself.")
                    },
                    confirmButton = {
                        TextButton(onClick = { prompt.respond(true) }) { Text("Connect") }
                    },
                    dismissButton = {
                        TextButton(onClick = { prompt.respond(false) }) { Text("Cancel") }
                    },
                )
            }

            discardRecall?.let { respond ->
                AlertDialog(
                    onDismissRequest = { respond(false) },
                    title = { Text("Discard unsynced answers?") },
                    text = { Text("Removing this machine will delete Recall answers saved only on this phone.") },
                    confirmButton = {
                        TextButton(onClick = { respond(true) }) { Text("Discard answers", color = Mono.Error) }
                    },
                    dismissButton = {
                        TextButton(onClick = { respond(false) }) { Text("Keep it") }
                    },
                )
            }

            SnackbarHost(
                hostState = snackbarHostState,
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))
                    .padding(horizontal = 16.dp, vertical = 12.dp),
            ) { data ->
                Snackbar(
                    snackbarData = data,
                    shape = RoundedCornerShape(12.dp),
                    containerColor = Mono.SurfaceRaised,
                    contentColor = Mono.Text,
                    actionColor = Mono.Accent,
                )
            }
        }
    }
}
