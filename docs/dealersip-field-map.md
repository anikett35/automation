# Dealersip purchase form: field map

Captured 2026-11-20 from "Make a Purchase" (empty form, pid=-1). Source: POST /Inventory/Purchase.

| field | type | required | max length | options (first 12) |
|---|---|---|---|---|
| idPurchaseID | hidden |  |  |  |
| datPurchaseDate | date | yes |  |  |
| vcRcNumber | text |  |  |  |
| vcSellerId1 | text |  | 20 |  |
| vcSellerId2 | text |  | 20 |  |
| vcSellerName | text |  | 100 |  |
| vcSellerAddress | text |  | 100 |  |
| vcSellerCity | text |  | 50 |  |
| vcSellerState | text |  | 50 |  |
| vcSellerPostalCode | text |  | 10 |  |
| vcSellerPhone | text |  | 11 |  |
| vcSellerAlternatePhone | text |  | 11 |  |
| vcSellerEmail | email |  | 50 |  |
| expenseDate | date |  |  |  |
| expenseDescription | text |  |  |  |
| expenseAmount | number |  |  |  |
| expensePaymentsJson | hidden |  |  |  |
| decGrossBuyingPrice | number |  |  |  |
| decTaxRate | hidden |  |  |  |
| decTaxAmount | number |  |  |  |
| decNetBuyingPrice | number |  |  |  |
| decTotalExpenses | number |  |  |  |
| decAmountPaid | number |  |  |  |
| decMarginPercent | number |  |  |  |
| decMinimumSellingPrice | number | yes |  |  |
| decMaximumSellingPrice | number |  |  |  |
| chStockNumber | text |  | 10 |  |
| vcVIN | text | yes | 20 |  |
| vcSellerPlateNo | text |  | 20 |  |
| vcEngineNumber | text |  | 20 |  |
| intYear | number | yes |  |  |
| bintKilometers | number | yes |  |  |
| decEngineHours | number |  |  |  |
| vcExteriorColor | text | yes | 20 |  |
| vcInteriorColor | text | yes | 20 |  |
| bitFinancingAvailable | checkbox |  |  |  |
| bitFeatured | checkbox |  |  |  |
| nvcNotes | textarea |  | 500 |  |
| nvcHistory | textarea |  | 5000 |  |
| nvcPromotionalContent | textarea |  | 1000 |  |
| specialFeatures | checkbox |  |  |  |
| nvcWebsiteContent | hidden |  |  |  |
| chStatus | select | yes |  | P=Published; D=Draft; I=Inactive |
| chTransactionType | select | yes |  | P=Purchase; L=Listing |
| vcVehicleType | select | yes |  | Used=Used; New=New |
| intTrimID | select | yes |  | 712=Audi A3 PREMIUM; 35=Audi A3 STANDARD; 713=Audi A3 TECHNOLOGY; 714=Audi A4 PREMIUM PLUS; 715=Audi A4 TECHNOLOGY; 718=Audi A6 50 TDI; 716=Audi A6 PREMIUM PLUS; 717=Audi A6 TECHNOLOGY; 721=Audi A8 50TDI; 720=Audi A8 55TFSI; 719=Audi A8 TECHNOLOGY; 724=Audi Audi TT COUPE |
| intSellerPartyId | select | yes |  |  |
| expensePartyId | select |  |  |  |
| intTaxCode | select |  |  | 4=Tax on Purchase 18% |
| intPaymentAccountId | select |  |  | 11=Bank Account; 5=Cash on Hand |
