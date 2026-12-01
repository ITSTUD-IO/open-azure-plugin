# Container Apps Bicep workflow

Install Open Azure and select the application repository in Codex Desktop. Ask “Prepare a Container App for this image as reviewable Bicep, with monitoring and logging. Ask for missing inputs and validate locally.” The installed [workflow](../../plugins/open-azure/skills/prepare-container-app/SKILL.md) includes the [Bicep source](../../plugins/open-azure/skills/prepare-container-app/assets/main.bicep), a [non-secret example](../../plugins/open-azure/skills/prepare-container-app/assets/example.json) and [prerequisites and instrumentation](../../plugins/open-azure/skills/prepare-container-app/references.md).

Reproduce the credential-free scaffold from this checkout with Node, Git and standalone Bicep on PATH:

```sh
node --test scripts/container-app-workflow.test.mjs
```

This uses a temporary Git repository, a synthetic immutable image reference and a fresh output directory. It tests local compilation, missing data, existing files and Terraform detection. For real applications supply their actual configuration and review the resulting code before requesting Dev deployment approval.
