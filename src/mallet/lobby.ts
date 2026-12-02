import { deploymentLine } from '../base/identity'
import { lobbyResponse as baseLobby } from '../base/lobby'
import { admitted, baseOwnerClaim } from '../base/setup-state'
import { identity } from '../identity'
import { edition } from './profile'
import { readShopProfile } from './shop-profile'
import { shopHome } from './ui/shop-profile'
import { page } from './ui/shell'

export async function lobbyResponse(request: Request, bindings: Parameters<typeof baseLobby>[1]) {
  if (new URL(request.url).pathname === '/' && ['GET', 'HEAD'].includes(request.method) && admitted(request, bindings.AUTH_ORIGIN)) {
    const profile = await readShopProfile(bindings.DB)
    if (profile && await baseOwnerClaim(bindings.DB)) {
      const response = await page(profile.name, shopHome(profile))
      return request.method === 'HEAD' ? new Response(null, response) : response
    }
  }
  const response = await baseLobby(request, bindings, identity)
  if (!response?.ok || !response.body || !edition.showLobbyPurpose) return response

  const purpose = deploymentLine({ ...identity, purpose: edition.copy.purpose })
  return new HTMLRewriter()
    .on('html[data-state="claimed"] .door-card > .line', { element: element => { element.setInnerContent(purpose) } })
    .on('html[data-state="claimed"] .credit a', { element: element => { element.setInnerContent('Mallet') } })
    .transform(response)
}
