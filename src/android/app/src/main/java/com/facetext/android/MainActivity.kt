package com.facetext.android

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.facetext.android.data.api.ApiClient
import com.facetext.android.data.auth.TokenStore
import com.facetext.android.data.model.ConversationDTO
import com.facetext.android.data.ws.WsClient
import com.facetext.android.ui.login.LoginScreen
import com.facetext.android.ui.login.LoginViewModel
import com.facetext.android.ui.theme.FaceTextTheme

class MainActivity : ComponentActivity() {
    private lateinit var tokenStore: TokenStore
    private lateinit var wsClient: WsClient

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        tokenStore = TokenStore(this)
        val api = ApiClient.api(tokenStore)
        wsClient = WsClient(tokenStore)

        setContent {
            FaceTextTheme {
                val loginVm: LoginViewModel = viewModel(factory = LoginViewModel.factory(api, tokenStore))
                val state by loginVm.state.collectAsState()
                Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
                    if (state.user == null) {
                        LoginScreen(loginVm)
                    } else {
                        LoggedInPlaceholder(
                            username = state.user?.username ?: "",
                            onLogout = {
                                wsClient.close()
                                loginVm.logout()
                            },
                            loadConversations = { api.conversations().items },
                        )
                    }
                }
            }
        }
    }

    override fun onDestroy() {
        if (isFinishing) wsClient.close()
        super.onDestroy()
    }
}

@Composable
private fun LoggedInPlaceholder(
    username: String,
    onLogout: () -> Unit,
    loadConversations: suspend () -> List<ConversationDTO>,
) {
    var conversations by remember { mutableStateOf<List<ConversationDTO>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(username) {
        try {
            conversations = loadConversations()
        } catch (_: Exception) {
            error = "Signed in, but could not load conversations (server may be unavailable)."
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 24.dp, vertical = 32.dp),
        verticalArrangement = Arrangement.Top,
    ) {
        Spacer(Modifier.height(24.dp))
        Text("Signed in as @$username", style = MaterialTheme.typography.headlineSmall)
        Spacer(Modifier.height(8.dp))
        Text(
            "Conversation list (scaffold)",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(16.dp))
        when {
            error != null -> Text(error ?: "", color = MaterialTheme.colorScheme.error)
            conversations == null -> Text("Loading conversations...")
            conversations!!.isEmpty() -> Text("No conversations yet.")
            else -> LazyColumn(modifier = Modifier.weight(1f).fillMaxWidth()) {
                items(conversations!!, key = { it.id }) { convo ->
                    Text(
                        text = convo.title ?: convo.id,
                        style = MaterialTheme.typography.bodyLarge,
                        modifier = Modifier.padding(vertical = 8.dp),
                    )
                }
            }
        }
        Spacer(Modifier.height(16.dp))
        TextButton(onClick = onLogout) { Text("Log out") }
    }
}
