import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { Sql } from "postgres"

import { Database } from "../../framework/foundation/mod.ts"
import {
  AccessRequestsLive,
  MemberWorkLive,
  AccessReviewsLive,
  ApplicationReportersLive,
  AuthorizationService,
  type AuthorizationServiceContract,
  DutyRulesLive,
  EmergencyAccessLive,
  EmergencySignInLive,
  SignInHistoryLive,
  UpkeepLive,
  makeAuthorizationTestLayer,
} from "../../framework/modules/authorization/mod.ts"
import { AuthService, type AuthServiceContract } from "../../framework/modules/auth/mod.ts"
import { partial } from "./partial.ts"
import { NumberingLive } from "../../framework/modules/numbering/mod.ts"
import { ApprovalCurrenciesLive } from "../../erp/runtime/adapters/approval-currencies.ts"
import { ApprovalDeadlinesLive } from "../../erp/runtime/adapters/approval-deadlines.ts"
import { ApprovalMemberWorkLive, ApprovalsLive } from "../../framework/modules/approvals/mod.ts"
import {
  customFieldPointsOf,
  customFieldReferencesOf,
  CustomFieldsLive,
} from "../../framework/modules/custom-fields/mod.ts"
import {
  documentTemplatePointsOf,
  DocumentTemplatesLive,
} from "../../framework/modules/document-templates/mod.ts"
import { PrintLayoutsLive, printLayoutPointsOf } from "../../framework/modules/print-layouts/mod.ts"
import { makePostgresDatabase } from "../../framework/platform/mod.ts"
import {
  AccountingFiscalCalendarLive,
  AccountingLive,
  GeneralLedgerLive,
  JournalListLive,
} from "../../erp/modules/accounting/mod.ts"
import { StockKeepingLive, StockListsLive } from "../../erp/modules/inventory/mod.ts"
import {
  BillingCreditExposureLive,
  BillingInvoiceLayoutLive,
  InvoiceRenderFormsLive,
  BillingLive,
  BillingFollowsReceiptsLive,
  BillingModule,
  BillFieldsLive,
  BillingOpeningLive,
  BillListLive,
  InvoiceListLive,
  CreditNoteListsLive,
  PartyBalancesLive,
  BillPayableTerms,
} from "../../erp/modules/billing/mod.ts"
import {
  DocumentSearchLive,
  DocumentsLive,
  NoObjectSourcesLive,
  type ObjectSource,
} from "../../erp/modules/documents/mod.ts"
import { GovernanceLive } from "../../extensions/governance/mod.ts"
import {
  HelpdeskLive,
  TicketMemberWorkLive,
  TicketSituationSourcesLive,
} from "../../extensions/helpdesk/mod.ts"
import { RecallSituationSourceLive } from "../../extensions/quality/mod.ts"
import {
  NoSituationSourcesLive,
  SituationMemberWorkLive,
  SituationsLive,
  WorkingCalendarLive,
} from "../../erp/modules/situations/mod.ts"
import {
  ApplicationReportsLive,
  ReportObjectsLive,
  ReportSituationSourceLive,
} from "../../erp/modules/application_reports/mod.ts"
import { ApplicationReportRulesLive } from "../../erp/runtime/application-reports.ts"
import { InsightsLive } from "../../erp/modules/insights/mod.ts"
import {
  CurrencyReaderLive,
  ExchangeRatesLive,
  MigrationSignOffLive,
} from "../../erp/modules/accounting/mod.ts"
import {
  DocumentColorsLive,
  LegalEntityDaysLive,
  OrgUnitsLive,
  SupplierListLive,
} from "../../erp/modules/party/mod.ts"
import {
  IndonesianChartTemplatesLive,
  IndonesianIdentifierSchemesLive,
  LocalizationIdLive,
} from "../../extensions/localization_id/mod.ts"
import {
  PartyGrantLegalEntitiesLive,
  partyReferenceTarget,
  PartyContactsLive,
  PayeeAccountReaderLive,
  PartyLive,
} from "../../erp/modules/party/mod.ts"
import {
  OrderToCashLive,
  ProcessJobEnqueuerLive,
  ProcessJobTimesLive,
} from "../../erp/modules/process/mod.ts"
import { ListEntityLive } from "../../erp/runtime/adapters/list-entity.ts"
import { ListViewsLive } from "../../erp/runtime/adapters/list-views.ts"
import {
  CashAccountDaysLive,
  OrderAdvancesLive,
  PayeeAccountCheckLive,
  SettlementOrderAdvancesLive,
  PayableTermsReader,
  PayableTermsReaderLive,
  ReceivableTermsReader,
  ReceivableTermsReaderLive,
  PaymentListLive,
  SettlementLive,
} from "../../erp/modules/settlement/mod.ts"
import {
  productReferenceTarget,
  ProductFieldsLive,
  ProductLive,
  ProductListLive,
} from "../../erp/modules/product/mod.ts"
import {
  OrderReceiptsReaderLive,
  ProcurementLive,
  ProcurementModule,
  PurchaseDocumentsLive,
  PurchaseListsLive,
  PurchaseOrderLayoutLive,
} from "../../erp/modules/procurement/mod.ts"
import {
  InventoryGrantWarehousesLive,
  InventoryLive,
  ItemNamesFollowProductsLive,
} from "../../erp/modules/inventory/mod.ts"
import {
  SalesCustomerFieldsLive,
  OrderReceivableTerms,
  CustomerGroupsLive,
  SalesDocumentsLive,
  SalesListsLive,
  OrderApprovalCheckLive,
  SalesLive,
} from "../../erp/modules/sales/mod.ts"
import { TaxLive } from "../../erp/modules/tax/mod.ts"
import { makeMessagingService, MessagingService } from "../../framework/modules/messaging/mod.ts"
import { ManagedMemberWorkLive } from "../../erp/runtime/adapters/managed-member-work.ts"
import { MembershipManagersLive } from "../../framework/modules/identity/mod.ts"
import { MemberManagersLive } from "../../erp/runtime/adapters/access-review-managers.ts"
import { IdentityMembershipAccessLive } from "../../erp/runtime/adapters/identity-membership-access.ts"
import { PaymentPromiseLive } from "../../erp/modules/communication/mod.ts"
import { PaymentPromiseSituationSourceLive } from "../../erp/runtime/adapters/payment-promise-situation-source.ts"
import { PurchaseSituationSourceLive } from "../../erp/runtime/adapters/purchase-situation-source.ts"
import { StockSituationSourceLive } from "../../erp/runtime/adapters/stock-situation-source.ts"
import { SalesSituationSourcesLive } from "../../erp/runtime/adapters/sales-situation-sources.ts"
import { PayeeAccountSituationSourceLive } from "../../erp/runtime/adapters/payee-account-situation-source.ts"
import { AccessSituationSourcesLive } from "../../erp/runtime/adapters/access-situation-sources.ts"
import { XlsxReaderLive } from "../../erp/runtime/spreadsheet/xlsx-reader.ts"

type Grant = {
  readonly userAccountId: string
  readonly tenantId: string
  readonly capability: string
}

/**
 * The PostgreSQL-backed services an ERP chain test composes: platform, authorization with the given
 * grants, numbering, the general ledger, products, and stock keeping.
 */
export const erpChainLayers = (
  client: Sql,
  grants: ReadonlyArray<Grant>,
  /** Replaces the given grants, for a test that needs grants stored in PostgreSQL. */
  stored?: AuthorizationServiceContract,
  /** What extensions show; their tables have to be there, so a test names them. */
  objects: Layer.Layer<
    ReadonlyArray<ObjectSource>,
    never,
    AuthorizationServiceContract | typeof Database.Service
  > = NoObjectSourcesLive,
) => {
  const database = Layer.succeed(Database, makePostgresDatabase(client))

  const given = makeAuthorizationTestLayer(
    // SAFETY: the grants have the shape the test layer takes.
    grants as Parameters<typeof makeAuthorizationTestLayer>[0],
  )

  const authorization =
    stored === undefined ? given : Layer.merge(given, Layer.succeed(AuthorizationService, stored))

  const platform = Layer.mergeAll(database, authorization)

  const numbering = NumberingLive.pipe(
    Layer.provide(
      Layer.merge(database, AccountingFiscalCalendarLive.pipe(Layer.provide(database))),
    ),
  )

  const ledger = GeneralLedgerLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        platform,
        numbering,
        IndonesianChartTemplatesLive,
        CashAccountDaysLive.pipe(Layer.provide(database)),
      ),
    ),
  )

  const product = ProductLive.pipe(
    Layer.provide(platform),
    Layer.provide(ItemNamesFollowProductsLive.pipe(Layer.provide(database))),
  )

  const customFieldReferences = customFieldReferencesOf(
    ["party.party", "product.product"],
    [partyReferenceTarget, productReferenceTarget],
  ).pipe(Layer.provide(database))

  const customFields = CustomFieldsLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        platform,
        customFieldReferences,
        customFieldPointsOf(["sales.customer", "product.product", "billing.supplier_bill"]),
      ),
    ),
  )

  const salesCustomerFields = SalesCustomerFieldsLive.pipe(
    Layer.provide(Layer.mergeAll(platform, customFields, customFieldReferences)),
  )

  const productFields = ProductFieldsLive.pipe(
    Layer.provide(Layer.mergeAll(platform, customFields, customFieldReferences)),
  )

  const stock = StockKeepingLive.pipe(Layer.provide(Layer.mergeAll(platform, ledger, product)))

  const messaging = Layer.effect(MessagingService, makeMessagingService).pipe(
    Layer.provide(database),
  )

  const party = PartyLive.pipe(
    Layer.provide(Layer.mergeAll(platform, messaging, IndonesianIdentifierSchemesLive)),
  )

  const tax = TaxLive.pipe(Layer.provide(platform))

  // A tenant of a chain test has no row in Auth, so its days are those of UTC; fresh, because a test may bring its own.
  const legalEntityDays = Layer.fresh(LegalEntityDaysLive).pipe(
    Layer.provide(
      Layer.merge(
        platform,
        Layer.succeed(
          AuthService,
          partial<AuthServiceContract>()({
            currentTenantDay: () =>
              Effect.map(Clock.currentTimeMillis, (now) => ({
                date: new Date(now).toISOString().slice(0, 10),
                timeZone: "UTC",
              })),
          }),
        ),
      ),
    ),
  )

  const currencyRequirements = Layer.merge(
    CurrencyReaderLive.pipe(Layer.provide(platform)),
    legalEntityDays,
  )

  const creditExposure = BillingCreditExposureLive.pipe(
    Layer.provide(Layer.merge(platform, currencyRequirements)),
  )

  const approvals = ApprovalsLive.pipe(
    Layer.provide(platform),
    Layer.provide(ApprovalCurrenciesLive.pipe(Layer.provide(currencyRequirements))),
    Layer.provide(
      ApprovalDeadlinesLive.pipe(Layer.provide(WorkingCalendarLive.pipe(Layer.provide(platform)))),
    ),
  )

  const orderAdvances = SettlementOrderAdvancesLive.pipe(Layer.provide(database))

  const sales = SalesDocumentsLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        platform,
        party,
        tax,
        numbering,
        creditExposure,
        orderAdvances,
        approvals,
        messaging,
      ),
    ),
  )

  const legacySales = SalesLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        platform,
        messaging,
        creditExposure,
        OrderApprovalCheckLive.pipe(Layer.provide(Layer.merge(database, approvals))),
        numbering,
        Layer.effect(OrderReceivableTerms, ReceivableTermsReader).pipe(
          Layer.provide(ReceivableTermsReaderLive),
          Layer.provide(database),
        ),
      ),
    ),
  )

  const inventory = InventoryLive.pipe(Layer.provide(Layer.merge(platform, messaging)))

  const migrationSignOffs = MigrationSignOffLive.pipe(Layer.provide(Layer.merge(platform, ledger)))
  const exchangeRates = ExchangeRatesLive.pipe(Layer.provide(platform))

  const documentModules = [BillingModule, ProcurementModule]

  const printLayoutPoints = printLayoutPointsOf(
    documentModules.flatMap((manifest) =>
      (manifest.extensionPoints ?? []).flatMap((point) =>
        point.kind === "print-layout" ? [point] : [],
      ),
    ),
  )

  const printLayouts = PrintLayoutsLive.pipe(
    Layer.provide(Layer.merge(platform, printLayoutPoints)),
  )

  const documentColors = DocumentColorsLive.pipe(Layer.provide(platform))

  const documentTemplates = DocumentTemplatesLive.pipe(
    Layer.provide(Layer.merge(platform, documentTemplatePointsOf(documentModules))),
  )

  const orderLayout = PurchaseOrderLayoutLive.pipe(
    Layer.provide(Layer.mergeAll(platform, printLayouts, printLayoutPoints, party)),
  )

  const orderReceipts = OrderReceiptsReaderLive.pipe(Layer.provide(database))

  const receiptFollowUp = BillingFollowsReceiptsLive.pipe(
    Layer.provide(Layer.mergeAll(database, approvals, orderReceipts, ledger)),
  )

  const procurement = ProcurementLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        orderLayout,
        platform,
        party,
        inventory,
        messaging,
        approvals,
        receiptFollowUp,
        numbering,
        exchangeRates,
        product,
        tax,
      ),
    ),
  )

  const purchasing = PurchaseDocumentsLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        orderLayout,
        documentTemplates,
        documentColors,
        platform,
        approvals,
        receiptFollowUp,
        numbering,
        party,
        product,
        tax,
        stock,
        ledger,
        procurement,
        exchangeRates,
      ),
    ),
  )

  const customerGroups = CustomerGroupsLive.pipe(Layer.provide(platform))

  const invoiceLayout = BillingInvoiceLayoutLive.pipe(
    Layer.provide(Layer.mergeAll(platform, printLayouts, printLayoutPoints, party, customerGroups)),
  )

  const billing = BillingLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        documentTemplates,
        documentColors,
        invoiceLayout,
        platform,
        ledger,
        numbering,
        tax,
        sales,
        party,
        product,
        purchasing,
        orderReceipts,
        legalEntityDays,
        approvals,
        messaging,
        Layer.effect(BillPayableTerms, PayableTermsReader).pipe(
          Layer.provide(PayableTermsReaderLive),
          Layer.provide(database),
        ),
      ),
    ),
  )

  const billFields = BillFieldsLive.pipe(
    Layer.provide(Layer.mergeAll(platform, customFields, customFieldReferences)),
  )

  const listRequirements = Layer.merge(
    platform,
    ListEntityLive.pipe(Layer.provide(Layer.merge(ledger, legalEntityDays))),
  )

  const billList = BillListLive.pipe(Layer.provide(Layer.merge(listRequirements, customFields)))

  const documentLists = Layer.mergeAll(
    SalesListsLive,
    PurchaseListsLive,
    InvoiceListLive,
    CreditNoteListsLive,
    PaymentListLive,
    SupplierListLive,
    ProductListLive,
    JournalListLive,
    StockListsLive,
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        listRequirements,
        customFields,
        PartyBalancesLive.pipe(Layer.provide(platform)),
      ),
    ),
  )

  const listViews = ListViewsLive.pipe(
    Layer.provide(Layer.mergeAll(platform, billList, documentLists)),
  )

  const billingOpening = BillingOpeningLive.pipe(
    Layer.provide(Layer.mergeAll(platform, ledger, party)),
  )

  const settlement = SettlementLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        platform,
        ledger,
        billing,
        numbering,
        approvals,
        PayeeAccountReaderLive.pipe(Layer.provide(database)),
        XlsxReaderLive,
      ),
    ),
  )

  const reporters = Layer.mergeAll(
    platform,
    ApplicationReportRulesLive,
    ApplicationReportersLive.pipe(Layer.provide(database)),
  )

  const objectSources = ReportObjectsLive.pipe(Layer.provide(objects), Layer.provide(reporters))

  const contacts = PartyContactsLive.pipe(Layer.provide(platform))

  const documents = DocumentsLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        legacySales,
        sales,
        procurement,
        purchasing,
        billing,
        settlement,
        stock,
        approvals,
        party,
        contacts,
        exchangeRates,
        objectSources,
      ),
    ),
  )

  const applicationReports = ApplicationReportsLive.pipe(
    Layer.provide(Layer.merge(reporters, documents)),
  )

  const documentSearch = DocumentSearchLive.pipe(
    Layer.provide(Layer.mergeAll(documents, billList, documentLists, stock, objectSources)),
  )

  const orgUnits = OrgUnitsLive.pipe(Layer.provide(platform))

  const jobEnqueuer = ProcessJobEnqueuerLive.pipe(Layer.provide(database))

  const jobTimes = ProcessJobTimesLive.pipe(Layer.provide(database))

  const duties = DutyRulesLive.pipe(
    Layer.provide(platform),
    Layer.provide(PartyGrantLegalEntitiesLive.pipe(Layer.provide(database))),
  )

  const managers = MembershipManagersLive.pipe(
    Layer.provide(platform),
    Layer.provide(IdentityMembershipAccessLive.pipe(Layer.provide(platform))),
  )

  const reviews = AccessReviewsLive.pipe(
    Layer.provide(platform),
    Layer.provide(MemberManagersLive.pipe(Layer.provide(managers))),
  )

  const grantPlaces = Layer.merge(PartyGrantLegalEntitiesLive, InventoryGrantWarehousesLive).pipe(
    Layer.provide(database),
  )

  const requests = AccessRequestsLive.pipe(
    Layer.provide(platform),
    Layer.provide(MemberManagersLive.pipe(Layer.provide(managers))),
    Layer.provide(grantPlaces),
  )

  const emergencyAccess = EmergencyAccessLive.pipe(
    Layer.provide(platform),
    Layer.provide(grantPlaces),
  )

  const emergencySignIns = Layer.mergeAll(EmergencySignInLive, SignInHistoryLive, UpkeepLive).pipe(
    Layer.provide(platform),
  )

  const memberWork = MemberWorkLive.pipe(
    Layer.provide(TicketMemberWorkLive),
    Layer.provide(SituationMemberWorkLive),
    Layer.provide(ApprovalMemberWorkLive),
    Layer.provide(ManagedMemberWorkLive.pipe(Layer.provide(managers))),
    Layer.provide(platform),
  )

  const payeeAccounts = PayeeAccountCheckLive.pipe(Layer.provide(Layer.merge(platform, contacts)))

  const paymentPromises = PaymentPromiseLive.pipe(Layer.provide(Layer.merge(platform, settlement)))

  const situationSources = TicketSituationSourcesLive.pipe(
    Layer.provide(PayeeAccountSituationSourceLive),
    Layer.provide(SalesSituationSourcesLive),
    Layer.provide(PurchaseSituationSourceLive),
    Layer.provide(StockSituationSourceLive),
    Layer.provide(RecallSituationSourceLive),
    Layer.provide(PaymentPromiseSituationSourceLive),
    Layer.provide(AccessSituationSourcesLive),
    Layer.provide(ReportSituationSourceLive),
    Layer.provide(NoSituationSourcesLive),
    Layer.provide(
      Layer.mergeAll(
        reporters,
        duties,
        reviews,
        requests,
        emergencyAccess,
        emergencySignIns,
        payeeAccounts,
        paymentPromises,
        sales,
        purchasing,
        stock,
        WorkingCalendarLive.pipe(Layer.provide(platform)),
      ),
    ),
  )

  const situations = SituationsLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        platform,
        messaging,
        approvals,
        billing,
        settlement,
        jobEnqueuer,
        jobTimes,
        situationSources,
      ),
    ),
  )

  const governance = GovernanceLive.pipe(Layer.provide(Layer.merge(platform, numbering)))

  const helpdesk = HelpdeskLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        platform,
        numbering,
        customFieldReferences,
        sales,
        WorkingCalendarLive.pipe(Layer.provide(platform)),
      ),
    ),
  )

  const insights = InsightsLive.pipe(
    Layer.provide(
      Layer.mergeAll(platform, ledger, orgUnits, exchangeRates, party, sales, billing, settlement),
    ),
  )

  const localization = LocalizationIdLive.pipe(Layer.provide(Layer.mergeAll(platform, ledger, tax)))

  const accounting = AccountingLive.pipe(
    Layer.provide(Layer.mergeAll(platform, messaging, legacySales)),
  )

  const orderToCash = OrderToCashLive.pipe(
    Layer.provide(Layer.mergeAll(platform, sales, stock, product)),
  )

  const advances = OrderAdvancesLive.pipe(
    Layer.provide(Layer.mergeAll(platform, sales, purchasing, settlement)),
  )

  const invoiceRenderForms = InvoiceRenderFormsLive.pipe(
    Layer.provide(Layer.mergeAll(platform, invoiceLayout, documentTemplates, documentColors)),
  )

  return Layer.mergeAll(
    memberWork,
    invoiceRenderForms,
    advances,
    platform,
    numbering,
    ledger,
    product,
    stock,
    messaging,
    party,
    contacts,
    payeeAccounts,
    paymentPromises,
    tax,
    sales,
    legacySales,
    billing,
    billFields,
    billList,
    documentLists,
    listViews,
    billingOpening,
    settlement,
    approvals,
    inventory,
    procurement,
    purchasing,
    documentSearch,
    documents,
    applicationReports,
    jobEnqueuer,
    situations,
    governance,
    helpdesk,
    insights,
    orgUnits,
    migrationSignOffs,
    exchangeRates,
    localization,
    accounting,
    orderToCash,
    customFields,
    customFieldReferences,
    salesCustomerFields,
    productFields,
    printLayouts,
    customerGroups,
    invoiceLayout,
    orderLayout,
    documentTemplates,
    documentColors,
  )
}
