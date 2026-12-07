package bi.atomic.workerdeck.app.sessions

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import bi.atomic.workerdeck.app.gateway.GatewayClient
import bi.atomic.workerdeck.app.ui.Wd
import bi.atomic.workerdeck.core.ffi.createProjectCall
import kotlinx.coroutines.launch

// New project: a folder on the gateway and an optional name. Agents come later, from the project's heading.
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NewProjectScreen(client: GatewayClient, recents: List<String>, onCreated: () -> Unit, onBack: () -> Unit) {
    BackHandler(onBack = onBack)
    val colors = Wd.colors
    val scope = rememberCoroutineScope()
    var folder by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var picking by remember { mutableStateOf(false) }
    var creating by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val dir = folder.trim().let { if (it.length > 1) it.trimEnd('/').ifEmpty { "/" } else it }

    Scaffold(
        containerColor = colors.background,
        topBar = {
            CenterAlignedTopAppBar(
                title = { Text("New project", style = MaterialTheme.typography.titleMedium) },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") } },
                actions = {
                    if (creating) {
                        CircularProgressIndicator(Modifier.padding(end = 16.dp).size(20.dp), strokeWidth = 2.dp)
                    } else {
                        TextButton(
                            onClick = {
                                creating = true
                                scope.launch {
                                    runCatching { client.perform(createProjectCall(dir, name, null)) }
                                        .onSuccess { onCreated() }
                                        .onFailure { error = "Could not create the project: ${describe(it)}" }
                                    creating = false
                                }
                            },
                            enabled = dir.startsWith("/"),
                        ) { Text("Create") }
                    }
                },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = colors.background),
            )
        },
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize().imePadding().padding(horizontal = 16.dp).testTag("new-project")) {
            error?.let { Text(it, color = colors.red, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(vertical = 8.dp)) }
            Heading("Folder")
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) { Field(folder, "/Users/you/projects/app", mono = true, tag = "project-folder") { folder = it } }
                TextButton(onClick = { picking = true }) { Text("Browse") }
            }
            if (recents.isNotEmpty()) RecentChips(recents) { folder = it }
            Heading("Name")
            Field(name, "Empty uses the folder name", capitalize = true, tag = "project-name") { name = it }
            Footer("Saved as .workerdeck.json when the folder has no project yet. Add agents from the project's heading.")
        }
    }
    if (picking) FolderPicker(client, onPick = { folder = it }, onDismiss = { picking = false })
}
