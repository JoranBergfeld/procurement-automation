// Subscription-wide Cost Management notifications are email-only, not an Azure Monitor action group.
// Deploy only through an approved subscription-scoped promotion after provisioning permissions are confirmed.
targetScope = 'subscription'

@description('Notification destination approved for subscription-wide cost information.')
@secure()
@minLength(1)
param notificationEmail string

@description('UTC start of the alert schedule.')
@minLength(1)
param scheduleStart string

@description('UTC end of the alert schedule; renew before expiry.')
@minLength(1)
param scheduleEnd string

resource anomaly 'Microsoft.CostManagement/scheduledActions@2025-03-01' = {
  name: 'procurement-subscription-anomaly'
  kind: 'InsightAlert'
  properties: {
    displayName: 'Subscription cost anomaly'
    status: 'Enabled'
    notification: {
      subject: 'Subscription cost anomaly detected'
      to: [notificationEmail]
    }
    notificationEmail: notificationEmail
    schedule: {
      frequency: 'Daily'
      startDate: scheduleStart
      endDate: scheduleEnd
    }
  }
}

output anomalyResourceId string = anomaly.id
