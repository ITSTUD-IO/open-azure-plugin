# Container Apps infrastructure for an existing image

Copy main.bicep into the application repository. This resource-group module defines a Container Apps environment, one HTTPS app, Log Analytics, an environment diagnostic setting for system logs and workspace-based Application Insights. The default ingress is internal. External ingress is an explicit application-owner choice. Review retention, ingress, replica limits and resulting charges for the target workload.

Supply an existing resource group, a compatible region, a pullable Linux image (repository@sha256:digest), the ACR login server, an existing user-assigned identity in this group and the URI of a Key Vault secret. Match the image's listening port, health paths and environment variable contract. Review network reachability, including DNS and private endpoints. The application consumes the secret through APP_SECRET.

Arrange prerequisites separately. ACR must accept ARM audience tokens. The runtime identity needs AcrPull on a conventional registry or Container Registry Repository Reader with appropriate repository scope/conditions for ABAC-enabled ACR. Grant only the required secret read access (for example Key Vault Secrets User). The module creates no role assignments. A future deployment identity needs rights to create the declared resources and diagnostic setting and to assign the existing identity. Keep it separate from the plugin Reader. Register Microsoft.App, Microsoft.Insights and Microsoft.OperationalInsights in the deployment subscription.

System events go to the workspace via the environment diagnostic setting. To emit application requests, traces and dependencies, instrument the existing application with its supported Azure Monitor OpenTelemetry distribution or Application Insights SDK and read APPLICATIONINSIGHTS_CONNECTION_STRING. Supplying that setting alone does not generate application telemetry. Review sampling, redaction and network egress before enabling telemetry.

Validate locally with the standalone Bicep CLI:

```sh
bicep lint main.bicep
bicep build main.bicep --stdout > /dev/null
```

Compilation checks syntax and resource types offline once the compiler is installed. Subscription policies, RBAC, quota, image pulls, probes and telemetry ingestion require a separately authorized integration test. There is no apply workflow.

Microsoft documentation: [managed identity image pulls](https://learn.microsoft.com/azure/container-apps/managed-identity-image-pull), [secret references](https://learn.microsoft.com/azure/container-apps/manage-secrets), [environment monitoring](https://learn.microsoft.com/azure/container-apps/log-options), [application instrumentation](https://learn.microsoft.com/azure/azure-monitor/app/opentelemetry-enable).
