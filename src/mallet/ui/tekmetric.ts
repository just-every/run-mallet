import type { TekmetricPreview, TekmetricReceipt } from '../imports/tekmetric-history'
import { tekmetricMoney } from '../imports/tekmetric-source'
import type { searchRepairHistory } from '../read-model/search'
import { box, e, field, money, when } from './common'

export function tekmetricUpload() {
  return box('Tekmetric repair history', `<p>Choose a saved Tekmetric repair order JSON file up to 128 KiB and 100 posted orders. Include the vehicle IDs and VINs in the file to link orders to vehicles already in Mallet.</p>
    <form method="post" action="/app/move-in/tekmetric-preview" enctype="multipart/form-data">
      <label>Tekmetric JSON file<input name="file" type="file" accept=".json,application/json" required></label>
      <button>Preview Tekmetric history</button>
    </form><details><summary>File format</summary>
      <p>Save a Tekmetric repair order response with a <code>content</code> array. Include the source order ID, shop ID, repair order number, vehicle ID, posted status, posting date and total sales in cents. For matching, add a <code>vehicles</code> array with each vehicle’s <code>id</code> and <code>vin</code>.</p>
    </details><p><a href="/app/repair-history">Search imported repair history</a></p>`)
}

const totals = (values: TekmetricPreview['totals'], review?: TekmetricPreview) => `<dl>${tekmetricMoney.map(([key, label]) => {
  if (values[key] === undefined) return ''
  const supplied = review?.amountsSupplied[key]
  return `<dt>${label}</dt><dd>${money(values[key])}${supplied !== undefined && supplied < review!.rows.length
    ? ` · supplied on ${supplied} of ${review!.rows.length} orders` : ''}</dd>`
}).join('')}</dl>`

const originalLink = (digest: string) => `<a href="/api/mallet/imports/tekmetric-original?digest=${e(digest)}">Download original JSON</a>`

const reasons = {
  missing_vin: 'No VIN supplied',
  unknown_vin: 'VIN has no matching vehicle in Mallet',
  ambiguous_vin: 'VIN matches several vehicles in Mallet',
}

export function tekmetricReview(result: TekmetricPreview) {
  return box('Review Tekmetric history', `<p>Tekmetric shop ${result.shopId} · ${result.rows.length} closed orders · ${result.matched} matched · ${result.unmatched} unmatched.</p>
    ${result.morePages ? '<p>This is one page of a multipage capture. Review each saved page separately.</p>' : ''}
    ${result.capturedAt ? `<p>Captured ${when(result.capturedAt)}</p>` : ''}
    ${totals(result.totals, result)}<p>Matched total sales ${money(result.matchedTotalSales)} · Unmatched total sales ${money(result.totals.totalSales - result.matchedTotalSales)}</p>
    <ul class="list">${result.rows.map(({ order, asset, unmatched }) => `<li class="plain">
      <span class="row-name">RO ${order.repairOrderNumber} · ${money(order.totals.totalSales)}</span>
      <span class="row-meta">Source order ${order.sourceId} · Vehicle ${order.vehicleId}${order.vin ? ` · ${e(order.vin)}` : ''} · ${unmatched ? reasons[unmatched] :
        `<a href="/app/assets/${e(encodeURIComponent(order.assetId!))}">${e(asset?.label ?? 'Linked vehicle')}</a>`}</span>
    </li>`).join('')}</ul>
    ${result.unmatched ? '<p>Unmatched orders will appear in search without a vehicle link. Supply any missing VINs in the capture and add matching VINs to the register, then review again.</p>' : ''}
    <p>Mallet indexes order and vehicle IDs, posting dates, VINs and the amounts shown here. The owner can download the exact source file with its other fields after applying.</p>
    <form method="post" action="/app/move-in/tekmetric-apply" enctype="multipart/form-data">
      <label>Choose the reviewed JSON file again<input name="file" type="file" accept=".json,application/json" required></label>
      <input type="hidden" name="fingerprint" value="${e(result.fingerprint)}">
      <label class="check"><input type="checkbox" name="confirm" value="yes" required> I approve these repair orders, vehicle links and totals.</label>
      <button>Apply Tekmetric history</button>
    </form>`)
}

export function tekmetricApplied(result: TekmetricReceipt) {
  return box('Tekmetric history applied', `<p>${result.added} orders added · ${result.updated} orders updated · ${result.orders} reviewed.</p>
    <p>${result.matched} matched · ${result.unmatched} unmatched · ${money(result.totals.totalSales)} total sales for the reviewed file.</p>
    <p>${originalLink(result.sourceDigest)} · <a href="/app/repair-history">Search imported repair history</a> · <a href="/app/move-in">Import another file</a></p>`)
}

export function repairHistoryPage(result: Awaited<ReturnType<typeof searchRepairHistory>>, owner: boolean) {
  const link = (offset: number) => '/app/repair-history?' + new URLSearchParams({ q: result.q, assetId: result.assetId, offset: String(offset) })
  return box('Search imported repair history', `<p>Read-only repair orders imported from Tekmetric.${result.assetLabel ? ` <a href="/app/assets/${e(encodeURIComponent(result.assetId))}">${e(result.assetLabel)}</a> · <a href="/app/repair-history">All vehicles</a>` : ''}</p>
    <form method="get" action="/app/repair-history">
      ${result.assetId ? `<input type="hidden" name="assetId" value="${e(result.assetId)}">` : ''}
      ${field('Repair order number, VIN or vehicle name', 'q', 'search', result.q, 'maxlength="200"')}
      <button>Search history</button>
    </form>
    ${result.orders.length ? `<ul class="list">${result.orders.map(order => `<li class="plain">
        <span class="row-name">Tekmetric RO ${order.repairOrderNumber} · ${money(order.totals.totalSales)}</span>
        <span class="row-meta">${when(order.postedDate)} · ${order.statusId === 6 ? 'Posted to A/R' : 'Posted'} · ${order.assetId ?
          `<a href="/app/assets/${e(encodeURIComponent(order.assetId))}">${e(order.assetLabel ?? 'Linked vehicle')}</a>` : 'Unmatched vehicle'}
          ${order.vin ? ` · ${e(order.vin)}` : ''}</span>
        <details><summary>Original totals and source IDs</summary>${totals(order.totals)}
          <p>Shop ${order.shopId} · Order ${order.sourceId} · Vehicle ${order.vehicleId}</p>
          ${owner ? `<p>${order.originalAvailable ? originalLink(order.sourceDigest) : 'Original JSON unavailable'}</p>` : ''}
        </details>
      </li>`).join('')}</ul>` : '<p>No imported repair orders match.</p>'}
    ${result.nextOffset === null ? '' : `<p><a href="${e(link(result.nextOffset))}">Next page</a></p>`}`)
}
