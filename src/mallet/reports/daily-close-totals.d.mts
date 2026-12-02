import type {CloseSource} from './daily-close-sources'

type TenderTotals = {
 paymentCents:number
 depositCents:number
 refundCents:number
 netTenderCents:number
}

export function summarizeClose(sources:CloseSource[]):TenderTotals & {
 tenderByMethod:(TenderTotals & {method:string;paymentCount:number;depositCount:number;refundCount:number})[]
 allocatedDepositCents:number
 allocatedAccountCreditCents:number
 customerCoreCreditCents:number
 supplierCoreCreditCents:number
 supplierReturnCreditCents:number
 coreReturnCount:number
 stockVariances:{itemId:string;sku:string;binId:string;bin:string;count:number;varianceMilli:number}[]
}
