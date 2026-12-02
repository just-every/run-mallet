import type { SavedShopProfile } from '../shop-profile'
import type { Actor } from '../auth'
import { weekdays } from '../shop-profile'
import { area, box, e, field, hidden } from './common'

export function shopServices(profile: SavedShopProfile) {
  if (!profile.offers.length) return ''
  return box('Services', '<ul>' + profile.offers.map(({ name, minutes }) =>
    `<li>${e(name)}${minutes ? ` · ${minutes} min` : ''}</li>`).join('') + '</ul>')
}

export function shopContact(profile: SavedShopProfile) {
  const phone = /^(.*?)(?:\s*(?:ext\.?|x)\s*(\d+))?$/i.exec(profile.phone)
  const digits = phone?.[1].replace(/[^\d]/g, '')
  const tel = digits ? (profile.phone.startsWith('+') ? '+' : '') + digits + (phone?.[2] ? ';ext=' + phone[2] : '') : ''
  const email = profile.email && encodeURIComponent(profile.email).replace('%40', '@')
  return [
    profile.phone && (tel ? `<a href="tel:${e(tel)}">${e(profile.phone)}</a>` : e(profile.phone)),
    email && `<a href="mailto:${e(email)}">${e(profile.email)}</a>`,
    profile.address && e(profile.address),
    profile.website && `<a href="${e(profile.website)}">Shop website</a>`,
  ].filter(Boolean).map(detail => `<p>${detail}</p>`).join('')
}

function shopHours(profile: SavedShopProfile) {
  const days = weekdays.filter(([key]) => profile.hours[key] !== undefined)
  if (!days.length) return ''
  const rows = days.map(([key, label]) => `<dt>${label}</dt><dd>${e(profile.hours[key]?.join(' and ') || 'Closed')}</dd>`).join('')
  return box('Shop hours', (profile.timeZone ? `<p>${e(profile.timeZone)}</p>` : '') + `<dl>${rows}</dl>`)
}

export function shopHome(profile: SavedShopProfile) {
  const contact = shopContact(profile)
  return `<div class="narrow">${profile.about ? `<p>${e(profile.about)}</p>` : ''}
    ${box('Plan a visit', '<p><a href="/book">Check online availability</a></p>' +
      (contact ? '<p>Contact the shop to arrange a visit.</p>' + contact : ''))}
    ${shopServices(profile)}${shopHours(profile)}
    <p><a href="/signin?returnTo=%2Fapp">Staff sign in</a></p>
  </div>`
}

export function staffShopProfile(profile: SavedShopProfile, role: Actor['role']) {
  return box('Shop profile', `<p>${e(profile.name)}${profile.address ? ' · ' + e(profile.address) : ''}</p>
    <p><a href="/">View customer page</a>${role === 'owner' || role === 'admin' ? ' · <a href="/app/bookings">Online appointments</a>' : ''}${role === 'owner' ? ' · <a href="/app/shop-profile">Edit shop profile</a>' : ''}</p>`) +
    shopServices(profile)
}

export function shopProfileForm(profile: SavedShopProfile, error = '') {
  return `<div class="narrow">${error ? `<p role="alert">${e(error)}</p>` : ''}${box('Customer page', `
    <p>These details are public. <a href="/">View customer page</a></p>
    <form method="post" action="/app/shop-profile">
      ${hidden('revision', profile.revision)}
      ${field('Shop name', 'name', 'text', profile.name, 'required maxlength="120"')}
      ${area('Introduction', 'about', profile.about, 'maxlength="500"')}
      ${field('Public phone', 'phone', 'tel', profile.phone, 'maxlength="40"')}
      ${field('Public email', 'email', 'email', profile.email, 'maxlength="254"')}
      ${field('Address', 'address', 'text', profile.address, 'maxlength="300"')}
      ${field('Website', 'website', 'url', profile.website, 'maxlength="300"')}
      ${area('Services', 'offers', profile.offers.map(({ name, minutes }) => minutes ? `${name} | ${minutes}` : name).join('\n'),
        'aria-describedby="services-help"')}
      <p id="services-help">Enter one service per line. Add an optional duration like Brake inspection | 45.</p>
      <fieldset><legend>Posted hours</legend>
      ${field('Time zone', 'timeZone', 'text', profile.timeZone, 'maxlength="100"')}
      <p>Enter hours like 08:00-12:00, 13:00-17:00, or enter closed. Leave a day blank to omit it.</p>
      ${weekdays.map(([key, label]) => field(label, key, 'text', profile.hours[key]?.join(', ') || (profile.hours[key] ? 'closed' : ''))).join('')}
      </fieldset>
      <button>Save shop profile</button>
    </form>`)}</div>`
}
