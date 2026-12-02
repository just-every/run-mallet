import { withFirstRun, type FirstRunContent } from '@runeditrun/rer/modules/first-run'
import firstRun from '../src/first-run.json'
import { applyShopProfile } from '../src/mallet/shop-profile'
import worker from './worker'

const { content } = firstRun as typeof firstRun & { content?: FirstRunContent }
export default withFirstRun(worker, { content, apply: applyShopProfile })
