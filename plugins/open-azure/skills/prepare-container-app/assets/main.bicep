targetScope = 'resourceGroup'

param location string
param appName string
param environmentName string
@description('Existing identity in this resource group with ACR pull and access to the referenced secret.')
param identityName string
param registryHost string
@description('Repository path including @sha256:digest in the specified ACR.')
param imageReference string
@description('HTTPS Key Vault secret URI, never its value.')
param secretUri string
param appEnvVarName string
@minValue(1)
@maxValue(65535)
param port int = 8080
param readinessPath string = '/ready'
param livenessPath string = '/health'
param externalIngress bool = false

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: identityName
}
resource workspace 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: '${environmentName}-logs'
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}
resource insights 'Microsoft.Insights/components@2020-02-02' = {
  name: '${appName}-insights'
  location: location
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: workspace.id
  }
}
resource environment 'Microsoft.App/managedEnvironments@2025-01-01' = {
  name: environmentName
  location: location
  properties: {
    appLogsConfiguration: { destination: 'azure-monitor' }
  }
}
resource systemLogs 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  scope: environment
  name: 'system-logs'
  properties: {
    workspaceId: workspace.id
    logs: [
      { category: 'ContainerAppSystemLogs', enabled: true }
      { category: 'ContainerAppConsoleLogs', enabled: true }
    ]
  }
}
resource app 'Microsoft.App/containerApps@2025-01-01' = {
  name: appName
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identity.id}': {} }
  }
  properties: {
    environmentId: environment.id
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: { external: externalIngress, targetPort: port, transport: 'auto', allowInsecure: false }
      registries: [
        { server: registryHost, identity: identity.id }
      ]
      secrets: [
        { name: 'app-secret', keyVaultUrl: secretUri, identity: identity.id }
      ]
    }
    template: {
      containers: [
        {
          name: 'app'
          image: '${registryHost}/${imageReference}'
          resources: { cpu: json('0.5'), memory: '1Gi' }
          env: [
            { name: appEnvVarName, secretRef: 'app-secret' }
            { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: insights.properties.ConnectionString }
          ]
          probes: [
            { type: 'Readiness', httpGet: { path: readinessPath, port: port }, periodSeconds: 10 }
            { type: 'Liveness', httpGet: { path: livenessPath, port: port }, periodSeconds: 30 }
            { type: 'Startup', tcpSocket: { port: port }, periodSeconds: 5, failureThreshold: 24 }
          ]
        }
      ]
      scale: {
        minReplicas: 1
        maxReplicas: 4
        rules: [
          { name: 'http-load', http: { metadata: { concurrentRequests: '40' } } }
        ]
      }
    }
  }
}
