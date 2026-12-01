import { deploymentLine } from '../base/identity'
import { lobbyResponse as baseLobby } from '../base/lobby'
import { identity } from '../identity'
import { edition } from './profile'

export async function lobbyResponse(request: Request, bindings: Parameters<typeof baseLobby>[1]) {
  const response = await baseLobby(request, bindings, identity)
  if (!response?.ok || !response.body || !edition.showLobbyPurpose) return response

  const purpose = deploymentLine({ ...identity, purpose: edition.copy.purpose })
  return new HTMLRewriter()
    .on('html[data-state="claimed"] .door-card > .line', { element: element => { element.setInnerContent(purpose) } })
    .on('html[data-state="claimed"] .credit a', { element: element => { element.setInnerContent('Mallet') } })
    .transform(response)
}
