import source from './profile.json'

interface MalletProfile {
  equipmentCategory?: {
    label: string
    choices: string[]
  }
  visitBooking?: {
    resourceLabel: string
    resources: string[]
    assigneeLabel: string
    requestLabel: string
    timeExample: string
  }
  customerEstimate?: {
    title: string
    introduction: string
  }
}

export const profile: MalletProfile = source
