package com.clupai.monocode.ui

import android.content.Context
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.clupai.monocode.R
import com.clupai.monocode.core.Pairing
import com.clupai.monocode.model.PhoneModel
import com.clupai.monocode.ui.Type.semibold
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning

/** Google's own scanner page: the app itself never sees the camera, so it asks for no permission. */
private fun scan(context: Context, model: PhoneModel)
{
    val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).enableAutoZoom().build()
    GmsBarcodeScanning.getClient(context, options).startScan()
        .addOnSuccessListener { model.receive(it.rawValue.orEmpty()) }
        .addOnFailureListener { model.showNotice("The scanner didn't open. Paste the link instead.") }
}

/** Connects a machine. With [close] it lies over the app, to add one more. */
@Composable
internal fun PairScreen(model: PhoneModel, close: (() -> Unit)? = null)
{
    val busy by model.pairingBusy.collectAsState()
    var manual by rememberSaveable { mutableStateOf(false) }
    val focus = LocalFocusManager.current

    LaunchedEffect(model, close != null) {
        var was = false
        var before = model.pairing.value
        model.pairingBusy.collect { now ->
            if (!was && now) {
                before = model.pairing.value
            }
            // A failure leaves its reason on screen, and the form with it. So does a "no" to a question on the way.
            if (pairingDone(was, now, model.notice.value, before, model.pairing.value)) {
                close?.invoke()
            }
            was = now
        }
    }

    Box(
        Modifier.fillMaxSize().background(Mono.Background)
            .windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.ime)),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            Modifier.widthIn(max = 520.dp).verticalScroll(rememberScrollState())
                .padding(start = 20.dp, end = 20.dp, top = if (close == null) 44.dp else 12.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                AppMark()
                if (close != null) {
                    TextTap("Close", close, Modifier.testTag("pair-close"), Mono.TextMuted, !busy)
                }
            }
            Text(
                if (close == null) "Connect a machine" else "Connect another machine",
                Modifier.testTag("pair-needed").semantics { heading() },
                style = Type.Title2.semibold,
            )
            if (manual) {
                AddressForm(model, busy)
            } else {
                CodeForm(model, busy)
            }
            TextTap(
                if (manual) "Use a code instead" else "Use an address and a token",
                {
                    focus.clearFocus()
                    manual = !manual
                },
                Modifier.fillMaxWidth().testTag("pair-manual"),
                Mono.TextMuted,
            )
        }
    }
}

/** Whether an attempt just ended with a new pairing in place. */
internal fun pairingDone(wasBusy: Boolean, busy: Boolean, notice: String?, before: Pairing?, after: Pairing?): Boolean =
    wasBusy && !busy && notice == null && before != after

@Composable
private fun AppMark()
{
    Box(Modifier.size(56.dp).panel(RoundedCornerShape(13.dp), Color.Black), contentAlignment = Alignment.Center) {
        // An app icon is drawn with a third of it cut away around the edges.
        Image(painterResource(R.drawable.ic_launcher_foreground), null, Modifier.requiredSize(84.dp))
    }
}

@Composable
private fun CodeForm(model: PhoneModel, busy: Boolean)
{
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    // Not saved with the page: the link holds a secret.
    var link by remember { mutableStateOf("") }

    fun connect()
    {
        if (!model.pairingBusy.value && link.isNotBlank()) {
            focus.clearFocus()
            model.receive(link)
            link = ""
        }
    }

    Help("On your Mac, open MonoCode's settings, choose Connections, then Connect a phone. On a server, run ",
        "monocode-host connect", ".")
    PrimaryButton("Scan the code", !busy, {
        focus.clearFocus()
        model.dismissNotice()
        scan(context, model)
    }, Modifier.testTag("pair-scan"))
    // Masked like the token: a pasted link carries a secret.
    Field("Or paste the link", link, { link = it }, "pair-link", "monocode://connect…", KeyboardType.Uri, ImeAction.Go,
        ::connect, hidden = true)
    PrimaryButton("Connect", link.isNotBlank(), ::connect, Modifier.testTag("pair-connect"), busy)
}

@Composable
private fun AddressForm(model: PhoneModel, busy: Boolean)
{
    val focus = LocalFocusManager.current
    var address by rememberSaveable { mutableStateOf("") }
    var token by remember { mutableStateOf("") }
    var name by rememberSaveable { mutableStateOf("Phone") }
    var shown by remember { mutableStateOf(false) }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { shown = false }

    val url = address.trim().trimEnd('/')
    val ready = url.isNotEmpty() && Pairing.TOKEN.matches(token.trim())

    fun submit()
    {
        if (ready && !model.pairingBusy.value) {
            focus.clearFocus()
            model.dismissNotice()
            if (!permitsAddress(url)) {
                model.showNotice(NEEDS_HTTPS)
                return
            }
            model.pair(url, token.trim(), name.trim().ifEmpty { "Phone" })
        }
    }

    Help("On the machine, run ", "monocode-host pair --name phone", " and paste the token.")
    Field("Host address", address, { address = it }, "pair-address", "https://", KeyboardType.Uri, ImeAction.Next)
    Field("Token", token, { token = it }, "pair-token", "", KeyboardType.Password, ImeAction.Next, hidden = !shown) {
        TextTap(if (shown) "Hide" else "Show", { shown = !shown }, color = Mono.TextMuted)
    }
    Field("Name", name, { name = it }, "pair-name", "Phone", KeyboardType.Text, ImeAction.Done, ::submit)
    PrimaryButton("Pair", ready, ::submit, Modifier.testTag("pair-submit"), busy)
}

@Composable
private fun Help(before: String, command: String, after: String)
{
    Hint(
        buildAnnotatedString {
            append(before)
            withStyle(SpanStyle(Mono.Text, 13.5.sp, fontFamily = FontFamily.Monospace, background = Mono.SurfaceRaised)) {
                append(" $command ")
            }
            append(after)
        },
        style = Type.Subheadline,
    )
}

@Composable
private fun Field(
    label: String,
    value: String,
    change: (String) -> Unit,
    tag: String,
    example: String,
    keyboard: KeyboardType,
    action: ImeAction,
    done: (() -> Unit)? = null,
    hidden: Boolean = false,
    trailing: @Composable () -> Unit = {},
)
{
    var focused by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Hint(label, Modifier.clearAndSetSemantics {})
        BasicTextField(
            value = value,
            onValueChange = change,
            modifier = Modifier.fillMaxWidth().testTag(tag).onFocusChanged { focused = it.isFocused }
                .semantics { contentDescription = label },
            textStyle = Type.Subheadline.copy(color = Mono.Text),
            keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = keyboard, imeAction = action),
            keyboardActions = if (done == null) KeyboardActions.Default else KeyboardActions { done() },
            singleLine = true,
            visualTransformation = if (hidden) PasswordVisualTransformation() else VisualTransformation.None,
            cursorBrush = SolidColor(Mono.Accent),
        ) { field ->
            Row(
                Modifier.panel(Mono.FieldShape, Mono.Fill)
                    .border(1.dp, if (focused) Mono.StrokeStrong else Mono.Stroke, Mono.FieldShape)
                    .heightIn(min = 50.dp).padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(Modifier.weight(1f)) {
                    if (value.isEmpty()) {
                        Text(example, Modifier.clearAndSetSemantics {}, color = Mono.TextFaint, style = Type.Subheadline, maxLines = 1)
                    }
                    field()
                }
                trailing()
            }
        }
    }
}
