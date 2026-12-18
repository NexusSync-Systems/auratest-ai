targetScope = 'resourceGroup'

@description('Azure region for the pilot data.')
param location string = 'swedencentral'

@description('Globally unique storage account name.')
param storageAccountName string = 'nxsreports${uniqueString(resourceGroup().id)}'

@description('Log Analytics daily ingestion cap in GB. This is not a billing limit.')
@minValue(1)
param dailyLogCapGb int = 1

var tags = {
  application: 'NexusSync Web Assurance'
  environment: 'pilot'
}

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageAccountName
  location: location
  kind: 'StorageV2'
  sku: {
    name: 'Standard_LRS'
  }
  tags: tags
  properties: {
    accessTier: 'Hot'
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    deleteRetentionPolicy: {
      enabled: true
      days: 14
    }
    containerDeleteRetentionPolicy: {
      enabled: true
      days: 14
    }
  }
}

resource reports 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'reports'
  properties: {
    publicAccess: 'None'
  }
}

resource workspace 'Microsoft.OperationalInsights/workspaces@2022-10-01' = {
  name: 'log-nexussync-assurance-pilot'
  location: location
  tags: tags
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: 30
    workspaceCapping: {
      dailyQuotaGb: dailyLogCapGb
    }
    features: {
      disableLocalAuth: true
      enableLogAccessUsingOnlyResourcePermissions: true
    }
  }
}

resource insights 'Microsoft.Insights/components@2020-02-02' = {
  name: 'appi-nexussync-assurance-pilot'
  location: location
  kind: 'web'
  tags: tags
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: workspace.id
    DisableLocalAuth: true
    DisableIpMasking: false
  }
}

output reportContainer string = reports.name
output storageAccount string = storage.name
output storageBlobEndpoint string = storage.properties.primaryEndpoints.blob
output logAnalyticsResourceId string = workspace.id
output applicationInsightsResourceId string = insights.id
