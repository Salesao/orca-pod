// Both Pi loaders resolve the legacy namespace to their own SDK packages.
import { Type, getSupportedThinkingLevels } from '@mariozechner/pi-ai';
import { defineTool } from '@mariozechner/pi-coding-agent';
import { lstat, readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The extension is connected by the link ~/.pi/agent/extensions/orca-pod-setup -> <skill>/pi-extension.
// The Pi loader resolves relative imports from the link's path, so the skill directory is found
// from the file's real path and the form scripts are loaded lazily, only when the tool is called.
// The form scripts import the sibling skill orca-pod: without it, instead of ERR_MODULE_NOT_FOUND
// the tool returns a clear error (pipeline-skill.mjs itself imports nothing from orca-pod).
async function loadSetupScripts(formOnly = false) {
  const here = path.dirname(realpathSync(fileURLToPath(import.meta.url)));
  const scripts = path.resolve(here, '../scripts');
  const load = (name) => import(pathToFileURL(path.join(scripts, name)).href);
  const { expectedPipelineSkill, findPipelineSkill, PIPELINE_MISSING } = await load('pipeline-skill.mjs');
  const setupSkillDir = path.resolve(here, '..');
  if (!findPipelineSkill(setupSkillDir)) throw new Error(PIPELINE_MISSING(expectedPipelineSkill(setupSkillDir)));
  const [form, catalogs, location, upgrade] = await Promise.all([
    load('pipeline-form.mjs'), load('catalogs.mjs'), load('../../orca-pod/scripts/config-location.mjs'),
    load('../../orca-pod/scripts/profile-upgrade.mjs'),
  ]);
  const readFormOnlyConfig = formOnly ? (await load('form-only-config.mjs')).readFormOnlyConfig : undefined;
  return { startPipelineForm: form.startPipelineForm, discoverCatalogs: catalogs.discoverCatalogs, location, upgradeProfiles: upgrade.upgradeProfiles, readFormOnlyConfig };
}

function formOutputSchema(Type) {
  const AgentSettings = Type.Object({ name: Type.String(), model: Type.String(), thinking: Type.String(),
    description: Type.Optional(Type.String()), instructions: Type.Optional(Type.String()) });
  const RoleSettings = Type.Object({
    provider: Type.Optional(Type.String()),
    model: Type.String(),
    modelSource: Type.Optional(Type.Literal('manual')),
    thinking: Type.String(),
    useSubagents: Type.Boolean(),
    subagents: Type.Array(AgentSettings),
  });
  const ProfileSettings = Type.Object({
    name: Type.String(),
    defaultProvider: Type.String(),
    maxSubagents: Type.Number(),
    roles: Type.Object({ planner: RoleSettings, implementer: RoleSettings, reviewer: Type.Optional(RoleSettings), chief_reviewer: Type.Optional(RoleSettings) }),
  });
  return Type.Object({
    status: Type.Union(['submitted', 'cancelled', 'timeout', 'aborted', 'error'].map((s) => Type.Literal(s))),
    targetPath: Type.String(),
    // false outside a Git repository: the config goes into the project folder, there is no .gitignore step.
    git: Type.Optional(Type.Boolean()),
    sourceHash: Type.Union([Type.String(), Type.Null()]),
    url: Type.String(),
    // Migration of the old .orca-pipeline/ and <project-root>/orca-pipeline.yaml into .orca-pod/: MOVED/IGNORED/SKIP lines joined by \n, or null.
    migration: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    profileUpgrade: Type.Optional(Type.Object({ status: Type.String(), kept: Type.Array(Type.String()), archived: Type.Array(Type.String()), backupPath: Type.Optional(Type.String()) })),
    yaml: Type.Optional(Type.String()),
    memory: Type.Optional(Type.Object({
      mode: Type.Union([Type.Literal('basic'), Type.Literal('local')]), receipt: Type.String(),
      device: Type.Optional(Type.String()),
      profileToken: Type.Optional(Type.String()),
    })),
    settings: Type.Optional(Type.Object({
      activeProfile: Type.String(),
      profiles: Type.Array(ProfileSettings),
    })),
    error: Type.Optional(Type.String()),
  });
}

async function readExistingConfig(file) {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('orca-pod.yaml must be a regular file, not a directory or a link');
    const text = await readFile(file, 'utf8');
    return { text, hash: createHash('sha256').update(text).digest('hex') };
  } catch (error) {
    if (error.code === 'ENOENT') return { text: '', hash: null };
    throw error;
  }
}

async function openBrowser(pi, url, cwd, signal) {
  const [command, args] = process.platform === 'darwin'
    ? ['open', [url]]
    : process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : ['xdg-open', [url]];
  const result = await pi.exec(command, args, { cwd, signal, timeout: 10000 });
  if (result.code !== 0 || result.killed) throw new Error('Could not open the browser automatically; open the form URL manually');
}

function toolResult(data, formOnly = false) {
  let text;
  if (data.status === 'submitted') {
    text = [
      'The user submitted the Orca pipeline settings from the browser form.',
      'Target file: ' + data.targetPath,
      ...(data.git === false ? ['Not a Git repository: the config goes into this folder; tell the user the path in one line.'] : []),
      'SHA-256 of the source file: ' + (data.sourceHash ?? '(there was no file)'),
      'Default profile (active_profile): ' + data.settings.activeProfile,
      ...data.settings.profiles.flatMap((p) => [
        'Profile ' + p.name + ': default_provider=' + p.defaultProvider + '; concurrent subagents up to ' + p.maxSubagents,
        ...Object.entries(p.roles).map(([role, r]) =>
          '  ' + role + ': ' + (r.provider || p.defaultProvider) + ' | ' + r.model + ' | ' + r.thinking + ' | use_subagents=' + r.useSubagents),
      ]),
      '',
      'The configuration is NOT saved yet; the pipeline roles were NOT started.',
      formOnly
        ? 'Continue the orca-pod-form skill: validate and save the submitted YAML using its safe form-only workflow; do not run the full setup.'
        : 'Continue the orca-pod-setup skill: re-read the target file and compare the SHA-256 (if it does not match, show the difference and ask the user what to do), show “was → now” per profile, write the whole YAML (comments in the old file are not carried over — say so if there were any) and run launch-provider.mjs --profiles — all profiles must be valid.',
      ...(data.memory ? [`After saving and validating, run setup-memory.mjs ${[
        data.memory.mode, data.memory.receipt, ...(data.memory.device ? [data.memory.device] : []),
        ...(data.memory.profileToken ? ['--profiles', data.memory.profileToken] : []),
      ].join(' ')} from the project root as described in step 6.`] : []),
      '',
      '```yaml', data.yaml.trimEnd(), '```',
    ].join('\n');
  } else {
    const reason = {
      cancelled: 'The user cancelled the form.',
      timeout: 'The wait for the form timed out.',
      aborted: 'The setup was interrupted.',
      error: 'Form error: ' + (data.error || 'unknown error'),
    }[data.status];
    text = reason + (data.profileUpgrade?.status === 'upgraded'
      ? ' The form did not make further changes. Do not create a YAML from default values.'
      : ' The configuration is unchanged. Do not create a YAML from default values.');
  }
  // The migration happens before the form opens, so it is reported whatever the outcome.
  if (data.migration) text = 'Config migration:\n' + data.migration + '\n— tell the user briefly (one line per result).\n' + text;
  if (data.profileUpgrade?.status === 'upgraded') {
    const { kept, archived, backupPath } = data.profileUpgrade;
    text = `Profile upgrade: retained ${kept.join(', ')}; archived ${archived.join(', ')}; full backup ${backupPath}.\n` + text;
  }
  return { content: [{ type: 'text', text }], details: data, structuredContent: data };
}

export default function (pi) {
  const activeForms = new Set();
  pi.on('session_shutdown', () => {
    for (const controller of activeForms) controller.abort();
    activeForms.clear();
  });

  pi.registerTool(defineTool({
    name: 'orca_pod_setup',
    label: 'Orca pipeline setup',
    description: 'Open the existing Orca pipeline configuration form in a browser. “Generate YAML” returns the chosen settings and YAML directly to this tool call, like pi-interview. No shell server, polling, sleep or result files. Resolve the project folder (the Git root; outside Git the current folder) and prefill the active orca-pod.yaml (the linked worktree’s own file if there is one, otherwise the shared one). Does not write that file or launch pipeline roles. After submission, follow orca-pod-setup for full setup or orca-pod-form in form_only mode. Cancellation must not generate default settings.',
    promptSnippet: 'Configure orca-pod.yaml through the browser form; the answer returns directly to the agent.',
    exposure: 'model-only',
    executionMode: 'sequential',
    parameters: Type.Object({
      timeout: Type.Optional(Type.Number({ description: 'Seconds before cancellation by deadline', default: 900, minimum: 1, maximum: 86400 })),
      no_open: Type.Optional(Type.Boolean({ description: 'Show form URL without launching the browser', default: false })),
      form_only: Type.Optional(Type.Boolean({ description: 'Edit an existing config without migrating or upgrading it', default: false })),
      current_yaml: Type.Optional(Type.String({ description: 'Previous generated YAML to prefill when reopening after a validation error; omit to use the project config' })),
    }, { additionalProperties: false }),
    outputSchema: formOutputSchema(Type),

    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      if (activeForms.size) throw new Error('A pipeline setup form is already open in this session');
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) controller.abort();
      activeForms.add(controller);
      let form;
      let targetPath = '';
      let sourceHash = null;
      let migration = null;
      let profileUpgrade;
      let git;
      const cancelledResult = () => toolResult({ status: 'aborted', targetPath, git, sourceHash, migration, profileUpgrade, url: form?.url || '' }, params.form_only);
      try {
        if (controller.signal.aborted) return cancelledResult();
        const { startPipelineForm, discoverCatalogs, location: configModule, upgradeProfiles, readFormOnlyConfig } = await loadSetupScripts(params.form_only);
        // Git is optional: outside a repository the config goes into the current folder (or its nearest parent with .orca-pod/).
        const location = configModule.configLocation(configModule.projectLocation(ctx.cwd));
        git = location.git;
        if (controller.signal.aborted) return cancelledResult();
        const root = location.worktreeRoot;
        let current;
        if (params.form_only) {
          targetPath = location.activePath;
          const existing = readFormOnlyConfig(location);
          current = { text: existing.text, hash: existing.sourceHash };
        } else {
          // Full setup migrates old layouts and upgrades profiles before reading them.
          migration = configModule.migrationText(configModule.migrateLegacyConfig(location));
          targetPath = location.activePath; // a migrated worktree file wins over the shared one
          current = await readExistingConfig(targetPath);
          if (current.hash !== null) {
            profileUpgrade = upgradeProfiles(targetPath);
            if (profileUpgrade.status === 'upgraded') current = await readExistingConfig(targetPath);
          }
        }
        sourceHash = current.hash;
        // Reload local configuration only. No AI sessions, paid probes or catalog network refresh.
        await ctx.modelRegistry.refresh({ allowNetwork: false, signal: controller.signal });
        if (controller.signal.aborted) return cancelledResult();
        if (ctx.modelRegistry.getError()) throw new Error('Pi could not load the model settings; check models.json');
        // Pi — the registry of the current session (the same catalog as pi --list-models); the other enabled agents — their own catalogs.
        const piModels = ctx.modelRegistry.getAvailable().map((model) => ({
          program: 'pi', provider: model.provider, id: model.id, levels: getSupportedThinkingLevels(model),
        }));
        // The Anthropic catalog from the session registry (the same one claude-bridge uses) — specific versions for Claude Code.
        const anthropicModels = ctx.modelRegistry.getAll().filter((model) => model.provider === 'anthropic')
          .map((model) => ({ id: model.id, levels: getSupportedThinkingLevels(model) }));
        const { models, sources, providers } = await discoverCatalogs({ cwd: root, piModels, anthropicModels });
        form = await startPipelineForm({
          memoryRoot: params.form_only ? undefined : root,
          models, sources, providers, currentYaml: params.current_yaml ?? current.text, targetPath, profileUpgrade,
          timeout: params.timeout ?? 900, signal: controller.signal,
        });
        if (controller.signal.aborted) return cancelledResult();
        const update = (message) => onUpdate?.({
          content: [{ type: 'text', text: message + '\n' + form.url }],
          details: { status: 'waiting', url: form.url, targetPath },
        });
        update('The form is open. Waiting for “Generate YAML” — the answer arrives directly, without file polling.');
        if (!params.no_open) {
          try { await openBrowser(pi, form.url, root, controller.signal); }
          catch {
            if (!controller.signal.aborted) update('The browser could not be opened automatically. Open this link manually:');
          }
        }
        // Browser POST resolves this Promise and Pi resumes the agent automatically.
        const outcome = await form.result;
        if (outcome.status === 'error') throw new Error(outcome.error);
        return toolResult({ ...outcome, targetPath, git, sourceHash, migration, profileUpgrade }, params.form_only);
      } catch (error) {
        if (controller.signal.aborted) return cancelledResult();
        throw error;
      } finally {
        form?.close();
        signal?.removeEventListener('abort', onAbort);
        activeForms.delete(controller);
      }
    },
  }));
}
