// Product records, exact import originals and approvals are portable. Identity and
// credential material are excluded; a fresh installation claims its own owner.
import {explainErasureFreshness} from './restore/notice.mjs'
import {validateStaged} from './restore/validate-staged.mjs'
import {validateAndQuarantineJobs} from './restore/validate-jobs.mjs'
import {validateSearchProjection} from './read-model/search-projection.mjs'
import {PortabilityError} from '@runeditrun/rer/modules/portability/storage'
import {redactDeclinedOutreachLinks} from './outreach-links.mjs'

async function validateArchive(staged) {
 try {
  await validateStaged(staged)
  await validateSearchProjection(staged.db,staged.tables)
  await validateAndQuarantineJobs(staged)
 } catch(error) {
  if(error instanceof PortabilityError)throw error
  throw new PortabilityError('mallet_graph:staged_validation',409)
 }
 return explainErasureFreshness()
}
export default {
 product:'workshop/mallet',
 validateStaged:validateArchive,
 exportRow(table,row) {
  if(table!=='mallet_records'||row.kind!=='outreach')return row
  const record=JSON.parse(row.value)
  if(record.kind!=='declined'||typeof record.content!=='string')return row
  const content=redactDeclinedOutreachLinks(record.content)
  return content===record.content?row:{...row,value:JSON.stringify({...record,content})}
 },
 // Value-free agent and Business retirement markers travel with the archive.
 excludeTables:['mallet_shop_profile','rer_first_run','mallet_woo_authority','mallet_declined_withdrawal_tokens','mallet_declined_mileage_links','agent_door_state','agent_door_agents','agent_door_calls','agent_door_approvals','agent_door_reviews','agent_door_usage','agent_door_relay','agent_door_replay_aliases','bs_settings','bs_overrides','bs_logo','bs_team','bs_audit','bs_assert','mallet_coverage_authority','mallet_api_clients','mallet_api_requests','mallet_assistant_keys','mallet_webhook_authority','mallet_status_authority','mallet_review_tokens','mallet_review_authority','mallet_saml_transactions','mallet_saml_sessions','mallet_enterprise_connections','mallet_enterprise_users','mallet_booking_reminder_tokens','mallet_outreach_authority','mallet_report_schedules','mallet_import_audit_context','mallet_staff_grants','mallet_retention_clock','mallet_booking_tokens','mallet_checkin_links','mallet_portal_tokens','mallet_portal_requests','mallet_intake_form_links','mallet_intake_secrets','mallet_agent_keys','mallet_customer_links','mallet_approval_links','mallet_approval_reminder_tokens','mallet_assert','mallet_auth_policy','mallet_factors','mallet_totp_pending','mallet_recovery_codes','mallet_session_proofs','mallet_auth_challenges','mallet_rate','mallet_connector_secrets'],
 replaceableTables:['mallet_meta'],
 requiredConfiguration:['OWNER_EMAIL','SESSION_SECRET','SETUP_TOKEN','AUTH_ORIGIN','MAIL_PROVIDER','MAIL_FROM'],
};
