package com.clupai.monocode.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.clupai.monocode.core.Pairing
import com.clupai.monocode.model.PhoneModel

@Composable
fun PairScreen(model: PhoneModel)
{
    val pairingBusy by model.pairingBusy.collectAsState()
    var hostAddress by rememberSaveable { mutableStateOf("") }
    var token by rememberSaveable { mutableStateOf("") }
    var showToken by rememberSaveable { mutableStateOf(false) }
    var deviceName by rememberSaveable { mutableStateOf("Phone") }

    val trimmedUrl = hostAddress.trim().trimEnd('/')
    val trimmedToken = token.trim()
    val canPair = !pairingBusy && trimmedUrl.isNotEmpty() && Pairing.TOKEN.matches(trimmedToken)

    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedTextColor = Mono.Text,
        unfocusedTextColor = Mono.Text,
        focusedContainerColor = Mono.Surface,
        unfocusedContainerColor = Mono.Surface,
        focusedBorderColor = Mono.Accent,
        unfocusedBorderColor = Color.Transparent,
        cursorColor = Mono.Accent,
        focusedLabelColor = Mono.TextMuted,
        unfocusedLabelColor = Mono.TextMuted,
        focusedPlaceholderColor = Mono.TextFaint,
        unfocusedPlaceholderColor = Mono.TextFaint,
    )

    val fieldTextStyle = TextStyle(
        fontSize = 15.sp,
        lineHeight = 22.sp,
        color = Mono.Text,
    )

    fun submit()
    {
        if (canPair) {
            model.pair(
                baseUrl = trimmedUrl,
                token = trimmedToken,
                name = deviceName.trim().ifEmpty { "Phone" },
            )
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Mono.Background)
            .statusBarsPadding()
            .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 32.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Spacer(modifier = Modifier.height(12.dp))

        Text(
            text = "Pair with a host",
            style = MaterialTheme.typography.headlineSmall.copy(
                color = Mono.Text,
                fontWeight = FontWeight.SemiBold,
            ),
        )

        Text(
            text = buildAnnotatedString {
                append("On the host, run ")
                withStyle(
                    SpanStyle(
                        color = Mono.Text,
                        background = Mono.SurfaceRaised,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 13.5.sp,
                    ),
                ) {
                    append(" monocode-host pair --name phone ")
                }
                append(" and paste the token.")
            },
            style = TextStyle(
                color = Mono.TextMuted,
                fontSize = 15.sp,
                lineHeight = 22.sp,
            ),
        )

        Spacer(modifier = Modifier.height(8.dp))

        OutlinedTextField(
            value = hostAddress,
            onValueChange = { hostAddress = it },
            label = { Text("Host address") },
            placeholder = { Text("https://vivobook.tailnet.ts.net") },
            singleLine = true,
            textStyle = fieldTextStyle,
            shape = RoundedCornerShape(12.dp),
            colors = fieldColors,
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Uri,
                imeAction = ImeAction.Next,
                autoCorrectEnabled = false,
            ),
            modifier = Modifier.fillMaxWidth(),
        )

        OutlinedTextField(
            value = token,
            onValueChange = { token = it },
            label = { Text("Token") },
            singleLine = true,
            textStyle = fieldTextStyle.copy(fontFamily = FontFamily.Monospace),
            shape = RoundedCornerShape(12.dp),
            colors = fieldColors,
            visualTransformation = if (showToken) {
                VisualTransformation.None
            } else {
                PasswordVisualTransformation()
            },
            trailingIcon = {
                TextButton(
                    onClick = { showToken = !showToken },
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Text(
                        text = if (showToken) "Hide" else "Show",
                        color = Mono.TextMuted,
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
            },
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Ascii,
                imeAction = ImeAction.Next,
                autoCorrectEnabled = false,
            ),
            modifier = Modifier.fillMaxWidth(),
        )

        OutlinedTextField(
            value = deviceName,
            onValueChange = { deviceName = it },
            label = { Text("Name") },
            singleLine = true,
            textStyle = fieldTextStyle,
            shape = RoundedCornerShape(12.dp),
            colors = fieldColors,
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Text,
                imeAction = ImeAction.Done,
            ),
            keyboardActions = KeyboardActions(
                onDone = { submit() },
            ),
            modifier = Modifier.fillMaxWidth(),
        )

        Spacer(modifier = Modifier.height(4.dp))

        Button(
            onClick = { submit() },
            enabled = canPair,
            shape = RoundedCornerShape(12.dp),
            colors = ButtonDefaults.buttonColors(
                containerColor = Mono.Accent,
                contentColor = Mono.Background,
                disabledContainerColor = Mono.SurfaceRaised,
                disabledContentColor = Mono.TextFaint,
            ),
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 50.dp),
        ) {
            if (pairingBusy) {
                CircularProgressIndicator(
                    modifier = Modifier.size(18.dp),
                    strokeWidth = 2.dp,
                    color = Mono.TextMuted,
                )
            } else {
                Text(
                    text = "Pair",
                    style = MaterialTheme.typography.labelLarge.copy(
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                    ),
                )
            }
        }
    }
}
