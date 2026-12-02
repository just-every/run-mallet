import {test} from 'node:test'
import {crankWebhookJourney} from './support/webhook-journey.mjs'

test('API-002: pinned public Crank workflow receives signed events and applies replay once',crankWebhookJourney)
