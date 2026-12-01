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


const defaults = {
  register: 'Customers',
  registerIntro: 'Every customer’s asset and its visits.',
  registerEmpty: 'Your register of customers’ assets starts here.',
  addRecord: 'New repair order',
  addRecordIntro: 'Step 1 of 2: add the customer’s asset. You book its visit on the next screen.',
  customer: 'Customer',
  customerName: 'Customer name',
  customerEmail: 'Customer email',
  record: 'Asset',
  recordLabel: 'Asset label',
  identifier: 'Identifier',
  recordDetails: 'Asset details',
  editRecord: 'Edit asset details',
  saveRecord: 'Save asset details',
  bookings: 'Visits',
  booking: 'Visit',
  book: 'Book visit',
  bookHeading: 'Book in a visit',
  bookingTitle: 'Repair request',
  resource: 'Bench / resource',
  resourceDefault: 'Bay 1',
  assignee: 'Technician',
  memberRole: 'Technician',
  adminRole: 'Service advisor',
  history: 'Every visit',
  historyEmpty: 'No visits recorded.',
  historyCsv: 'Download service history CSV',
  purpose: '{deployment} keeps your shop’s repair orders, customer approvals and service history in your account.',
}

type Profile = {
  registerHome?: boolean
  copy?: Partial<typeof defaults>
  category?: { label: string; options: string[] }
  defaultBookingMinutes?: number
}

function readProfile(value: Profile) {
  const keys = ['registerHome', 'copy', 'category', 'defaultBookingMinutes', 'equipmentCategory', 'visitBooking', 'customerEstimate']
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) {
    throw new Error('Mallet profile must be an object with supported register, booking or estimate settings.')
  }
  const { registerHome = false, copy = {}, category, defaultBookingMinutes } = value
  if (typeof registerHome !== 'boolean') throw new Error('Mallet profile registerHome must be a boolean.')
  if (!copy || typeof copy !== 'object' || Array.isArray(copy)) throw new Error('Mallet profile copy must be an object.')
  for (const [key, text] of Object.entries(copy)) {
    if (!Object.hasOwn(defaults, key) || typeof text !== 'string' || !text.trim()) {
      throw new Error('Invalid Mallet profile copy entry: ' + key)
    }
  }
  if (copy.purpose && !copy.purpose.includes('{deployment}')) throw new Error('Mallet profile purpose needs {deployment}.')
  if (category !== undefined && (!category || typeof category.label !== 'string' || !category.label.trim() || !Array.isArray(category.options) ||
    !category.options.length || new Set(category.options).size !== category.options.length ||
    category.options.some(option => typeof option !== 'string' || !option.trim() || option !== option.trim() || option.length > 100))) {
    throw new Error('Mallet profile category needs a label and unique options of up to 100 characters.')
  }
  if (defaultBookingMinutes !== undefined && (!Number.isInteger(defaultBookingMinutes) || defaultBookingMinutes < 1 || defaultBookingMinutes > 7 * 24 * 60)) {
    throw new Error('Mallet profile defaultBookingMinutes must be an integer from 1 to 10080.')
  }
  return { registerHome, copy: { ...defaults, ...copy }, showLobbyPurpose: copy.purpose !== undefined, category, defaultBookingMinutes }
}

export const edition = readProfile(source)
