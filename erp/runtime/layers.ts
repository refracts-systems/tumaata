import * as Layer from "effect/Layer"
import type { Sql } from "postgres"

import {
  AccountingServiceLive as AccountingServiceLayer,
  FinancialOperationServiceLive,
  AccountingFiscalCalendarLive,
  GeneralLedgerLive,
  JournalListLive,
} from "../modules/accounting/mod.ts"
import type { FinancialVerificationSignerService } from "../modules/accounting/mod.ts"
import { AuthLive as AuthServiceLayer, StepUpLive } from "../../framework/modules/auth/mod.ts"
import {
  AuthorizationLive as AuthorizationServiceLayer,
  DutyRulesLive as DutyRulesServiceLayer,
  EmergencyAccessLive as EmergencyAccessServiceLayer,
  ApplicationAdmissionLive,
  ApplicationConsentsLive as ApplicationConsentsServiceLayer,
  ApplicationRatesLive as ApplicationRatesServiceLayer,
  ApplicationEvents,
  ApplicationListenersLive,
  ApplicationReportersLive,
  ApplicationsLive as ApplicationsServiceLayer,
  EmergencyAdmissionLive,
  EmergencySignInLive as EmergencySignInServiceLayer,
  SignInHistoryLive as SignInHistoryServiceLayer,
  SecondFactorLive as SecondFactorServiceLayer,
  SignInLocksLive as SignInLocksServiceLayer,
  SignInRulesLive as SignInRulesServiceLayer,
  UpkeepLive as UpkeepServiceLayer,
  RuleHistoryLive as RuleHistoryServiceLayer,
  AccessRequestsLive as AccessRequestsServiceLayer,
  MemberWorkLive as MemberWorkServiceLayer,
  AccessReviewsLive as AccessReviewsServiceLayer,
  RoleTemplatesLive as RoleTemplatesServiceLayer,
  RolesLive as RolesServiceLayer,
  TeamsLive as TeamsServiceLayer,
} from "../../framework/modules/authorization/mod.ts"
import { featuresLayer } from "../../framework/modules/features/mod.ts"
import type { ModuleManifest } from "../../framework/modules/module/mod.ts"
import {
  IdentityEventPublisherLive,
  IdentityLive as IdentityServiceLayer,
  MembershipManagersLive as MembershipManagersServiceLayer,
  IdentityTypedActionCatalog,
  IdentityTypedEventCatalog,
} from "../../framework/modules/identity/mod.ts"
import {
  InventoryGrantWarehousesLive,
  InventoryLive as InventoryServiceLayer,
  ItemNamesFollowProductsLive,
  IdentityAssignmentsLive,
  StockConditionsLive,
  StockDaysLive,
  StockKeepingLive,
  StockListsLive,
} from "../modules/inventory/mod.ts"
import {
  EventDeliveryLive,
  MessagingLive as MessagingServiceLayer,
} from "../../framework/modules/messaging/mod.ts"
import { NumberingLive } from "../../framework/modules/numbering/mod.ts"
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
import { ApplicationDeliveriesLive as ApplicationDeliveriesServiceLayer } from "../../framework/modules/integrations/mod.ts"
import { applicationEvents } from "./application-events.ts"
import { ErpModules } from "./modules.gen.ts"
import {
  partyReferenceTarget,
  PartyContactsLive,
  PayeeAccountReaderLive,
  PartyGrantLegalEntitiesLive,
  PartyEventPublisherLive,
  PartyLive as PartyServiceLayer,
  SupplierListLive,
} from "../modules/party/mod.ts"
import {
  OrderToCashLive,
  ProcessJobEnqueuerLive as ProcessJobEnqueuerServiceLayer,
  ProcessJobTimesLive,
  ProcessLive as ProcessServiceLayer,
  ProcessCatalogEntries,
  ProcessStudioLive,
} from "../modules/process/mod.ts"
import {
  OrderReceiptsReaderLive,
  ProcurementLive,
  PurchaseApprovalSubject,
  PurchaseDocumentsLive,
  PurchaseListsLive,
  PurchaseOrderLayoutLive,
} from "../modules/procurement/mod.ts"
import {
  SalesCustomerFieldsLive,
  CustomerGroupsLive,
  OrderApprovalCheckLive,
  OrderApprovalSubject,
  QuotationApprovalSubject,
  ReturnApprovalSubject,
  SalesDocumentsLive,
  SalesListsLive,
  SalesLive as SalesServiceLayer,
  OrderReceivableTerms,
} from "../modules/sales/mod.ts"
import {
  PostgresDatabaseLive,
  PostgresReadYourWritesLive,
  WebCryptoLive,
} from "../../framework/platform/mod.ts"
import {
  financialLedgerLayer,
  financialStoreObservationLayer,
} from "./adapters/financial-ledger.ts"
import { RuleReadersLive } from "./adapters/rule-readers.ts"
import { ApprovalCurrenciesLive } from "./adapters/approval-currencies.ts"
import { ApprovalDeadlinesLive } from "./adapters/approval-deadlines.ts"
import { ApprovalResolversLive } from "./adapters/approval-resolvers.ts"
import { ManagedMemberWorkLive } from "./adapters/managed-member-work.ts"
import { IdentityAccountAuthorizerLive } from "./adapters/identity-account-authorizer.ts"
import { MemberManagersLive } from "./adapters/access-review-managers.ts"
import { AccessSituationSourcesLive } from "./adapters/access-situation-sources.ts"
import { PaymentPromiseSituationSourceLive } from "./adapters/payment-promise-situation-source.ts"
import { PurchaseSituationSourceLive } from "./adapters/purchase-situation-source.ts"
import { StockSituationSourceLive } from "./adapters/stock-situation-source.ts"
import { ListEntityLive } from "./adapters/list-entity.ts"
import { ListViewsLive } from "./adapters/list-views.ts"
import { SalesSituationSourcesLive } from "./adapters/sales-situation-sources.ts"
import { PayeeAccountSituationSourceLive } from "./adapters/payee-account-situation-source.ts"
import { IdentityMembershipAccessLive } from "./adapters/identity-membership-access.ts"
import { identityProviderLayer } from "./authentication/oidc.ts"
import type { TumaataRuntimeConfiguration } from "./config.ts"
import {
  ProductCategoriesLive,
  ProductFieldsLive,
  ProductLive,
  productReferenceTarget,
  ProductListLive,
} from "../modules/product/mod.ts"
import { TaxLive } from "../modules/tax/mod.ts"
import {
  BillingCreditExposureLive,
  BillingInvoiceLayoutLive,
  BillingLive,
  BillFieldsLive,
  BillingOpeningLive,
  BillListLive,
  InvoiceListLive,
  CreditNoteListsLive,
  PartyBalancesLive,
  BillPayableTerms,
  BillVarianceSubject,
  MissingGoodsSubject,
  BillingFollowsReceiptsLive,
} from "../modules/billing/mod.ts"
import {
  CashAccountDaysLive,
  CashClosesLive,
  OrderAdvancesLive,
  PayeeAccountCheckLive,
  SettlementOrderAdvancesLive,
  PayableTermsReader,
  PayableTermsReaderLive,
  ReceivableTermsReader,
  ReceivableTermsReaderLive,
  PaymentApprovalSubject,
  PaymentListLive,
  SettlementLive,
} from "../modules/settlement/mod.ts"
import { DocumentSearchLive, DocumentsLive, ObjectTypes } from "../modules/documents/mod.ts"
import {
  SituationMemberWorkLive,
  SituationsLive,
  WorkingCalendarLive,
} from "../modules/situations/mod.ts"
import {
  CommunicationAttemptLogLive,
  EmailPreferenceLive,
  EscalationEmailLive,
  PurchaseOrderEmailLive,
  PaymentPromiseLive,
  ReminderLive,
} from "../modules/communication/mod.ts"
import {
  ApplicationReportsLive,
  ReportObjectsLive,
  ReportSituationSourceLive,
} from "../modules/application_reports/mod.ts"
import { InsightsLive } from "../modules/insights/mod.ts"
import {
  CurrencyReaderLive,
  ExchangeRatesLive,
  MigrationSignOffLive,
} from "../modules/accounting/mod.ts"
import {
  DocumentColorsLive,
  LegalEntityDaysLive,
  OrgUnitsLive,
  RegisteredPlacesLive,
} from "../modules/party/mod.ts"
import { OnboardingLive } from "../modules/onboarding/mod.ts"
import { approvalSubjectsOf, ExtensionContributionsLive } from "./extensions.ts"
import { objectTypes } from "./objects.ts"
import { ApplicationReportRulesLive } from "./application-reports.ts"
import { ErpExtensionServicesLive } from "./extensions.gen.ts"
import { XlsxReaderLive } from "./spreadsheet/xlsx-reader.ts"

export const serviceLayers = (
  client: Sql,
  configuration: TumaataRuntimeConfiguration,
  financialSigner?: Layer.Layer<FinancialVerificationSignerService>,
  replicaClient?: Sql,
) => {
  const DatabaseLive = PostgresDatabaseLive(client)

  const readYourWrites =
    configuration.postgresReadYourWrites !== undefined && replicaClient !== undefined
      ? PostgresReadYourWritesLive(client, replicaClient, configuration.postgresReadYourWrites)
      : Layer.empty

  const PlatformCore = Layer.merge(DatabaseLive, readYourWrites)
  const PlatformLive = Layer.mergeAll(PlatformCore, WebCryptoLive)
  const financialLedger = financialLedgerLayer(DatabaseLive)
  const financialObservation = financialStoreObservationLayer(DatabaseLive)

  const AuthorizationLive = AuthorizationServiceLayer.pipe(Layer.provide(DatabaseLive))

  const BusinessRequirements = Layer.mergeAll(PlatformCore, AuthorizationLive)

  const GrantRequirements = Layer.mergeAll(
    BusinessRequirements,
    PartyGrantLegalEntitiesLive.pipe(Layer.provide(DatabaseLive)),
    InventoryGrantWarehousesLive.pipe(Layer.provide(DatabaseLive)),
  )

  const DutyRulesLive = DutyRulesServiceLayer.pipe(Layer.provide(GrantRequirements))
  const EmergencyAccessLive = EmergencyAccessServiceLayer.pipe(Layer.provide(GrantRequirements))

  const IdentityProviderLive = identityProviderLayer(configuration)

  const EmergencySignInLive = EmergencySignInServiceLayer.pipe(
    Layer.provide(Layer.merge(BusinessRequirements, IdentityProviderLive)),
  )

  const SignInHistoryLive = SignInHistoryServiceLayer.pipe(Layer.provide(BusinessRequirements))

  const RuleHistoryLive = RuleHistoryServiceLayer.pipe(
    Layer.provide(Layer.merge(BusinessRequirements, RuleReadersLive)),
  )

  const UpkeepLive = UpkeepServiceLayer.pipe(Layer.provide(BusinessRequirements))

  const SecondFactorLive = SecondFactorServiceLayer.pipe(Layer.provide(DatabaseLive))
  const SignInLocksLive = SignInLocksServiceLayer.pipe(Layer.provide(BusinessRequirements))

  const SignInRulesLive = SignInRulesServiceLayer.pipe(
    Layer.provide(Layer.merge(BusinessRequirements, IdentityProviderLive)),
  )

  const RolesLive = RolesServiceLayer.pipe(Layer.provide(GrantRequirements))

  const ApplicationEventsLive = Layer.succeed(ApplicationEvents, {
    offered: applicationEvents,
    sending: (configuration.applicationEventKeys ?? []).length > 0,
  })

  const ApplicationsLive = ApplicationsServiceLayer.pipe(
    Layer.provide(
      Layer.mergeAll(GrantRequirements, ApplicationEventsLive, ApplicationReportRulesLive),
    ),
  )

  const ApplicationConsentsLive = ApplicationConsentsServiceLayer.pipe(
    Layer.provide(BusinessRequirements),
  )

  const ApplicationRatesLive = ApplicationRatesServiceLayer.pipe(Layer.provide(DatabaseLive))

  const ReporterRequirements = Layer.mergeAll(
    BusinessRequirements,
    ApplicationReportRulesLive,
    ApplicationReportersLive.pipe(Layer.provide(DatabaseLive)),
  )

  const ApplicationDeliveriesLive = ApplicationDeliveriesServiceLayer.pipe(
    Layer.provide(
      ApplicationListenersLive.pipe(
        Layer.provide(Layer.merge(DatabaseLive, ApplicationEventsLive)),
      ),
    ),
    Layer.provide(BusinessRequirements),
  )

  const RoleTemplatesLive = RoleTemplatesServiceLayer.pipe(
    Layer.provide(Layer.merge(BusinessRequirements, RolesLive)),
  )

  const TeamsLive = TeamsServiceLayer.pipe(Layer.provide(BusinessRequirements))

  const MessagingLive = MessagingServiceLayer.pipe(Layer.provide(DatabaseLive))

  const IdentityLive = IdentityServiceLayer.pipe(
    Layer.provide(
      Layer.mergeAll(
        DatabaseLive,
        IdentityAccountAuthorizerLive.pipe(Layer.provide(AuthorizationLive)),
        IdentityEventPublisherLive.pipe(Layer.provide(MessagingLive)),
      ),
    ),
  )

  const AuthLive = AuthServiceLayer.pipe(
    Layer.provide(
      Layer.mergeAll(
        PlatformLive,
        IdentityLive,
        IdentityProviderLive,
        EmergencyAdmissionLive.pipe(Layer.provide(DatabaseLive)),
        ApplicationAdmissionLive.pipe(Layer.provide(DatabaseLive)),
      ),
    ),
  )

  const StepUpServiceLive = StepUpLive.pipe(
    Layer.provide(Layer.merge(PlatformLive, IdentityProviderLive)),
  )

  const NumberingServiceLive = NumberingLive.pipe(
    Layer.provide(
      Layer.merge(DatabaseLive, AccountingFiscalCalendarLive.pipe(Layer.provide(DatabaseLive))),
    ),
  )

  const ProductCategoryServiceLive = ProductCategoriesLive.pipe(Layer.provide(DatabaseLive))
  const WorkingCalendarServiceLive = WorkingCalendarLive.pipe(Layer.provide(BusinessRequirements))

  // What the installed extensions answer when a core module asks: nothing, when none is installed.
  const ContributionsLive = ExtensionContributionsLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        BusinessRequirements,
        NumberingServiceLive,
        ProductCategoryServiceLive,
        WorkingCalendarServiceLive,
      ),
    ),
  )

  // The things that other modules show beside documents: those of extensions, and what applications report.
  const ObjectSourcesLive = ReportObjectsLive.pipe(
    Layer.provide(ContributionsLive),
    Layer.provide(ReporterRequirements),
  )

  const PartyLive = PartyServiceLayer.pipe(
    Layer.provide(
      Layer.mergeAll(
        BusinessRequirements,
        PartyEventPublisherLive.pipe(Layer.provide(MessagingLive)),
        ContributionsLive,
      ),
    ),
  )

  const PartyContactServiceLive = PartyContactsLive.pipe(Layer.provide(BusinessRequirements))

  const LegalEntityDayServiceLive = LegalEntityDaysLive.pipe(
    Layer.provide(Layer.merge(BusinessRequirements, AuthLive)),
  )

  const CurrencyRequirements = Layer.merge(
    CurrencyReaderLive.pipe(Layer.provide(BusinessRequirements)),
    LegalEntityDayServiceLive,
  )

  const CreditExposureLive = BillingCreditExposureLive.pipe(
    Layer.provide(Layer.merge(BusinessRequirements, CurrencyRequirements)),
  )

  const MembershipManagersLive = MembershipManagersServiceLayer.pipe(
    Layer.provide(IdentityMembershipAccessLive),
    Layer.provide(BusinessRequirements),
  )

  const ApprovalServiceLive = ApprovalsLive.pipe(
    Layer.provide(BusinessRequirements),
    Layer.provide(ApprovalDeadlinesLive.pipe(Layer.provide(WorkingCalendarServiceLive))),
    Layer.provide(ApprovalCurrenciesLive.pipe(Layer.provide(CurrencyRequirements))),
    Layer.provide(ApprovalResolversLive.pipe(Layer.provide(MembershipManagersLive))),
    Layer.provide(
      approvalSubjectsOf([
        { subjectType: PurchaseApprovalSubject, measures: [] },
        { subjectType: BillVarianceSubject, measures: [] },
        MissingGoodsSubject,
        OrderApprovalSubject,
        QuotationApprovalSubject,
        ReturnApprovalSubject,
        PaymentApprovalSubject,
      ]),
    ),
  )

  const SalesLive = SalesServiceLayer.pipe(
    Layer.provide(
      Layer.mergeAll(
        BusinessRequirements,
        MessagingLive,
        CreditExposureLive,
        OrderApprovalCheckLive.pipe(Layer.provide(Layer.merge(DatabaseLive, ApprovalServiceLive))),
        NumberingServiceLive,
        Layer.effect(OrderReceivableTerms, ReceivableTermsReader).pipe(
          Layer.provide(ReceivableTermsReaderLive),
          Layer.provide(DatabaseLive),
        ),
      ),
    ),
  )

  const InventoryLive = InventoryServiceLayer.pipe(
    Layer.provide(ContributionsLive),
    Layer.provide(Layer.merge(BusinessRequirements, MessagingLive)),
  )

  const AccountingRequirements =
    financialSigner === undefined
      ? Layer.mergeAll(
          BusinessRequirements,
          MessagingLive,
          SalesLive,
          financialLedger,
          financialObservation,
        )
      : Layer.mergeAll(
          BusinessRequirements,
          MessagingLive,
          SalesLive,
          financialLedger,
          financialObservation,
          financialSigner,
        )

  const AccountingLive = AccountingServiceLayer.pipe(Layer.provide(AccountingRequirements))

  const LedgerLive = GeneralLedgerLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        BusinessRequirements,
        NumberingServiceLive,
        ContributionsLive,
        CashAccountDaysLive.pipe(Layer.provide(DatabaseLive)),
      ),
    ),
  )

  const ProcessJobEnqueuerLive = ProcessJobEnqueuerServiceLayer.pipe(Layer.provide(DatabaseLive))

  const FinancialOperationsLive = FinancialOperationServiceLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        BusinessRequirements,
        MessagingLive,
        SalesLive,
        ProcessJobEnqueuerLive,
        financialLedger,
        financialObservation,
      ),
    ),
  )

  const ProcessLive = ProcessServiceLayer.pipe(
    Layer.provide(
      Layer.mergeAll(BusinessRequirements, SalesLive, InventoryLive, AccountingLive, MessagingLive),
    ),
  )

  const ProcessCatalogLive = Layer.succeed(ProcessCatalogEntries, [
    ...IdentityTypedActionCatalog,
    ...IdentityTypedEventCatalog,
    ...ErpModules.flatMap(({ actions, events }) => [...actions, ...events]),
  ])

  const ProcessStudio = ProcessStudioLive.pipe(
    Layer.provide(Layer.mergeAll(DatabaseLive, AuthorizationLive, ProcessCatalogLive)),
  )

  const AccessReviewsLive = AccessReviewsServiceLayer.pipe(
    Layer.provide(BusinessRequirements),
    Layer.provide(MemberManagersLive.pipe(Layer.provide(MembershipManagersLive))),
  )

  const AccessRequestsLive = AccessRequestsServiceLayer.pipe(
    Layer.provide(GrantRequirements),
    Layer.provide(MemberManagersLive.pipe(Layer.provide(MembershipManagersLive))),
  )

  const MemberWorkServiceLive = MemberWorkServiceLayer.pipe(
    Layer.provide(SituationMemberWorkLive),
    Layer.provide(ApprovalMemberWorkLive),
    Layer.provide(ManagedMemberWorkLive.pipe(Layer.provide(MembershipManagersLive))),
    Layer.provide(ContributionsLive),
    Layer.provide(BusinessRequirements),
  )

  const ExchangeRateServiceLive = ExchangeRatesLive.pipe(Layer.provide(BusinessRequirements))

  const MigrationSignOffServiceLive = MigrationSignOffLive.pipe(
    Layer.provide(Layer.merge(BusinessRequirements, LedgerLive)),
  )

  const ProductServiceLive = ProductLive.pipe(
    Layer.provide(BusinessRequirements),
    Layer.provide(ItemNamesFollowProductsLive.pipe(Layer.provide(DatabaseLive))),
  )

  const TaxServiceLive = TaxLive.pipe(Layer.provide(BusinessRequirements))

  // The document types whose modules released a print layout in their manifests (ADR-0173).
  const PrintLayoutPointsLive = printLayoutPointsOf(
    ErpModules.flatMap((manifest) =>
      (manifest.extensionPoints ?? []).flatMap((point) =>
        point.kind === "print-layout" ? [point] : [],
      ),
    ),
  )

  const PrintLayoutServiceLive = PrintLayoutsLive.pipe(
    Layer.provide(Layer.merge(BusinessRequirements, PrintLayoutPointsLive)),
  )

  const DocumentColorServiceLive = DocumentColorsLive.pipe(Layer.provide(BusinessRequirements))

  // The document types whose modules released their fields to form templates (ADR-0235).
  const DocumentTemplateServiceLive = DocumentTemplatesLive.pipe(
    Layer.provide(Layer.merge(BusinessRequirements, documentTemplatePointsOf(ErpModules))),
  )

  const PurchaseOrderLayoutServiceLive = PurchaseOrderLayoutLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        BusinessRequirements,
        PrintLayoutServiceLive,
        PrintLayoutPointsLive,
        PartyLive,
      ),
    ),
  )

  const OrderReceiptsLive = OrderReceiptsReaderLive.pipe(Layer.provide(DatabaseLive))

  // Goods that arrive end the hold on their bills, and what was decided while they were missing (ADR-0260, ADR-0263).
  const ReceiptFollowUpLive = BillingFollowsReceiptsLive.pipe(
    Layer.provide(Layer.mergeAll(DatabaseLive, ApprovalServiceLive, OrderReceiptsLive, LedgerLive)),
  )

  const ProcurementLiveWithRequirements = ProcurementLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        PurchaseOrderLayoutServiceLive,
        BusinessRequirements,
        PartyLive,
        InventoryLive,
        MessagingLive,
        ApprovalServiceLive,
        ReceiptFollowUpLive,
        NumberingServiceLive,
        ExchangeRateServiceLive,
        ProductServiceLive,
        TaxServiceLive,
      ),
    ),
  )

  // The document types whose modules released custom fields in their manifests (ADR-0109).
  const CustomFieldPointsLive = customFieldPointsOf(
    ErpModules.flatMap((manifest) =>
      (manifest.extensionPoints ?? []).flatMap((point) =>
        point.kind === "custom-fields" ? [point.documentType] : [],
      ),
    ),
  )

  // The document types whose modules let custom fields name them (ADR-0176).
  const CustomFieldReferencesLive = customFieldReferencesOf(
    ErpModules.flatMap((manifest) =>
      (manifest.extensionPoints ?? []).flatMap((point) =>
        point.kind === "reference" ? [point.documentType] : [],
      ),
    ),
    [partyReferenceTarget, productReferenceTarget],
  ).pipe(Layer.provide(BusinessRequirements))

  const CustomFieldServiceLive = CustomFieldsLive.pipe(
    Layer.provide(
      Layer.mergeAll(BusinessRequirements, CustomFieldPointsLive, CustomFieldReferencesLive),
    ),
  )

  const ProductFieldsServiceLive = ProductFieldsLive.pipe(
    Layer.provide(
      Layer.mergeAll(BusinessRequirements, CustomFieldServiceLive, CustomFieldReferencesLive),
    ),
  )

  const SalesCustomerFieldsServiceLive = SalesCustomerFieldsLive.pipe(
    Layer.provide(
      Layer.mergeAll(BusinessRequirements, CustomFieldServiceLive, CustomFieldReferencesLive),
    ),
  )

  const CustomerGroupServiceLive = CustomerGroupsLive.pipe(Layer.provide(BusinessRequirements))

  const BillingInvoiceLayoutServiceLive = BillingInvoiceLayoutLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        BusinessRequirements,
        PrintLayoutServiceLive,
        PrintLayoutPointsLive,
        PartyLive,
        CustomerGroupServiceLive,
      ),
    ),
  )

  const StockKeepingServiceLive = StockKeepingLive.pipe(
    Layer.provide(ContributionsLive),
    Layer.provide(Layer.mergeAll(BusinessRequirements, LedgerLive, ProductServiceLive)),
  )

  const OrderAdvancesReceivedLive = SettlementOrderAdvancesLive.pipe(Layer.provide(DatabaseLive))

  const SalesDocumentServiceLive = SalesDocumentsLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        OrderAdvancesReceivedLive,
        CreditExposureLive,
        BusinessRequirements,
        PartyLive,
        TaxServiceLive,
        NumberingServiceLive,
        ApprovalServiceLive,
        MessagingLive,
      ),
    ),
  )

  const PurchaseDocumentServiceLive = PurchaseDocumentsLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        PurchaseOrderLayoutServiceLive,
        DocumentTemplateServiceLive,
        DocumentColorServiceLive,
        BusinessRequirements,
        ApprovalServiceLive,
        ReceiptFollowUpLive,
        NumberingServiceLive,
        PartyLive,
        ProductServiceLive,
        TaxServiceLive,
        StockKeepingServiceLive,
        LedgerLive,
        ProcurementLiveWithRequirements,
        ExchangeRateServiceLive,
      ),
    ),
  )

  const BillingServiceLive = BillingLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        DocumentTemplateServiceLive,
        DocumentColorServiceLive,
        BusinessRequirements,
        ApprovalServiceLive,
        OrderReceiptsLive,
        LegalEntityDayServiceLive,
        PurchaseDocumentServiceLive,
        LedgerLive,
        NumberingServiceLive,
        MessagingLive,
        TaxServiceLive,
        SalesDocumentServiceLive,
        PartyLive,
        ProductServiceLive,
        BillingInvoiceLayoutServiceLive,
        Layer.effect(BillPayableTerms, PayableTermsReader).pipe(
          Layer.provide(PayableTermsReaderLive),
          Layer.provide(DatabaseLive),
        ),
      ),
    ),
  )

  const BillFieldsServiceLive = BillFieldsLive.pipe(
    Layer.provide(
      Layer.mergeAll(BusinessRequirements, CustomFieldServiceLive, CustomFieldReferencesLive),
    ),
  )

  const ListRequirements = Layer.merge(
    BusinessRequirements,
    ListEntityLive.pipe(Layer.provide(Layer.merge(LedgerLive, LegalEntityDayServiceLive))),
  )

  const BillListServiceLive = BillListLive.pipe(
    Layer.provide(Layer.merge(ListRequirements, CustomFieldServiceLive)),
  )

  const DocumentListsLive = Layer.mergeAll(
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
        ListRequirements,
        CustomFieldServiceLive,
        PartyBalancesLive.pipe(Layer.provide(BusinessRequirements)),
      ),
    ),
  )

  const FeatureServiceLive = featuresLayer(
    ErpModules.flatMap((module: ModuleManifest) => module.features ?? []),
  ).pipe(Layer.provide(Layer.merge(BusinessRequirements, AuthLive)))

  const ListViewsServiceLive = ListViewsLive.pipe(
    Layer.provide(Layer.mergeAll(BusinessRequirements, BillListServiceLive, DocumentListsLive)),
  )

  const BillingOpeningServiceLive = BillingOpeningLive.pipe(
    Layer.provide(Layer.mergeAll(BusinessRequirements, LedgerLive, PartyLive)),
  )

  const SettlementServiceLive = SettlementLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        BusinessRequirements,
        LedgerLive,
        BillingServiceLive,
        NumberingServiceLive,
        ApprovalServiceLive,
        PayeeAccountReaderLive.pipe(Layer.provide(DatabaseLive)),
        XlsxReaderLive,
      ),
    ),
  )

  const DocumentsServiceLive = DocumentsLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        SalesLive,
        SalesDocumentServiceLive,
        ProcurementLiveWithRequirements,
        PurchaseDocumentServiceLive,
        BillingServiceLive,
        SettlementServiceLive,
        StockKeepingServiceLive,
        ApprovalServiceLive,
        PartyLive,
        PartyContactServiceLive,
        ExchangeRateServiceLive,
        ObjectSourcesLive,
      ),
    ),
  )

  const ApplicationReportServiceLive = ApplicationReportsLive.pipe(
    Layer.provide(Layer.merge(ReporterRequirements, DocumentsServiceLive)),
  )

  const DocumentSearchServiceLive = DocumentSearchLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        DocumentsServiceLive,
        BillListServiceLive,
        DocumentListsLive,
        StockKeepingServiceLive,
        ObjectSourcesLive,
      ),
    ),
  )

  const OrgUnitServiceLive = OrgUnitsLive.pipe(Layer.provide(BusinessRequirements))

  const RegisteredPlaceServiceLive = RegisteredPlacesLive.pipe(
    Layer.provide(Layer.merge(BusinessRequirements, ContributionsLive)),
  )

  const CashCloseServiceLive = CashClosesLive.pipe(
    Layer.provide(Layer.mergeAll(BusinessRequirements, LedgerLive, LegalEntityDayServiceLive)),
  )

  const StockDayServiceLive = StockDaysLive.pipe(
    Layer.provide(Layer.merge(BusinessRequirements, LegalEntityDayServiceLive)),
  )

  const StockConditionServiceLive = StockConditionsLive.pipe(
    Layer.provide(ContributionsLive),
    Layer.provide(BusinessRequirements),
  )

  const IdentityAssignmentServiceLive = IdentityAssignmentsLive.pipe(
    Layer.provide(BusinessRequirements),
  )

  const PayeeAccountCheckServiceLive = PayeeAccountCheckLive.pipe(
    Layer.provide(Layer.merge(BusinessRequirements, PartyContactServiceLive)),
  )

  const PaymentPromiseServiceLive = PaymentPromiseLive.pipe(
    Layer.provide(Layer.merge(BusinessRequirements, SettlementServiceLive)),
  )

  const SituationsServiceLive = SituationsLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        BusinessRequirements,
        MessagingLive,
        ApprovalServiceLive,
        BillingServiceLive,
        SettlementServiceLive,
        ProcessJobEnqueuerLive,
        ProcessJobTimesLive.pipe(Layer.provide(DatabaseLive)),
        PayeeAccountSituationSourceLive.pipe(
          Layer.provide(SalesSituationSourcesLive),
          Layer.provide(PurchaseSituationSourceLive),
          Layer.provide(StockSituationSourceLive),
          Layer.provide(PaymentPromiseSituationSourceLive),
          Layer.provide(AccessSituationSourcesLive),
          Layer.provide(ReportSituationSourceLive),
          Layer.provide(ContributionsLive),
          Layer.provide(
            Layer.mergeAll(
              ReporterRequirements,
              DutyRulesLive,
              AccessReviewsLive,
              AccessRequestsLive,
              EmergencyAccessLive,
              EmergencySignInLive,
              SignInHistoryLive,
              UpkeepLive,
              PayeeAccountCheckServiceLive,
              PaymentPromiseServiceLive,
              SalesDocumentServiceLive,
              PurchaseDocumentServiceLive,
              StockKeepingServiceLive,
              WorkingCalendarServiceLive,
            ),
          ),
        ),
      ),
    ),
  )

  // Read and resolved over HTTP; the e-mail worker sends (ADR-0141, ADR-0204).
  const EscalationEmailServiceLive = EscalationEmailLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        BusinessRequirements,
        MessagingLive,
        ProcessJobEnqueuerLive,
        ProcessLive,
        IdentityLive,
        CommunicationAttemptLogLive.pipe(Layer.provide(DatabaseLive)),
      ),
    ),
  )

  // Requested over HTTP while the deployment sends e-mail; the e-mail worker sends (ADR-0189).
  const PurchaseOrderEmailServiceLive = PurchaseOrderEmailLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        BusinessRequirements,
        AuthLive,
        ProcessJobEnqueuerLive,
        ProcessLive,
        PartyContactServiceLive,
        ProcurementLiveWithRequirements,
        PurchaseDocumentServiceLive,
        CommunicationAttemptLogLive.pipe(Layer.provide(DatabaseLive)),
      ),
    ),
  )

  // Started over HTTP while the deployment sends e-mail; the e-mail worker sends (ADR-0201).
  const ReminderServiceLive = ReminderLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        BusinessRequirements,
        BillingServiceLive,
        SettlementServiceLive,
        ExchangeRateServiceLive,
        PartyLive,
        PartyContactServiceLive,
        LegalEntityDayServiceLive,
        ProcessJobEnqueuerLive,
        ProcessLive,
        CommunicationAttemptLogLive.pipe(Layer.provide(DatabaseLive)),
      ),
    ),
  )

  const InsightsServiceLive = InsightsLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        BusinessRequirements,
        LedgerLive,
        OrgUnitServiceLive,
        PartyLive,
        ExchangeRateServiceLive,
        SalesDocumentServiceLive,
        BillingServiceLive,
        SettlementServiceLive,
      ),
    ),
  )

  const OrderToCashServiceLive = OrderToCashLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        BusinessRequirements,
        SalesDocumentServiceLive,
        StockKeepingServiceLive,
        ProductServiceLive,
      ),
    ),
  )

  const OrderAdvancesServiceLive = OrderAdvancesLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        BusinessRequirements,
        SalesDocumentServiceLive,
        PurchaseDocumentServiceLive,
        SettlementServiceLive,
      ),
    ),
  )

  const OnboardingServiceLive = OnboardingLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        BusinessRequirements,
        PartyLive,
        ProductServiceLive,
        StockKeepingServiceLive,
        SalesDocumentServiceLive,
        PartyContactServiceLive,
        SettlementServiceLive,
        BillingOpeningServiceLive,
        XlsxReaderLive,
      ),
    ),
  )

  const ApplicationLive = Layer.mergeAll(
    DatabaseLive,
    IdentityLive,
    AuthLive,
    AuthorizationLive,
    PartyLive,
    PartyContactServiceLive,
    SalesLive,
    InventoryLive,
    AccountingLive,
    LedgerLive,
    NumberingServiceLive,
    FinancialOperationsLive,
    ProcessJobEnqueuerLive,
    MessagingLive,
    EventDeliveryLive.pipe(Layer.provide(Layer.merge(DatabaseLive, MessagingLive))),
    ProcessLive,
    ProcessStudio,
    ProcurementLiveWithRequirements,
    ProductServiceLive,
    StockKeepingServiceLive,
    TaxServiceLive,
    CustomerGroupServiceLive,
    SalesDocumentServiceLive,
    SalesCustomerFieldsServiceLive,
    ProductFieldsServiceLive,
    BillFieldsServiceLive,
    BillListServiceLive,
    DocumentListsLive,
    ListViewsServiceLive,
    FeatureServiceLive,
    BillingServiceLive,
    BillingOpeningServiceLive,
    BillingInvoiceLayoutServiceLive,
    PurchaseOrderLayoutServiceLive,
    DocumentTemplateServiceLive,
    DocumentColorServiceLive,
    SettlementServiceLive,
    DocumentSearchServiceLive,
    DocumentsServiceLive,
    Layer.succeed(ObjectTypes, objectTypes),
    SituationsServiceLive,
    EmailPreferenceLive.pipe(Layer.provide(BusinessRequirements)),
    EscalationEmailServiceLive,
    PurchaseOrderEmailServiceLive,
    ReminderServiceLive,
    PaymentPromiseServiceLive,
    InsightsServiceLive,
    ApplicationReportServiceLive,
    OrgUnitServiceLive,
    RegisteredPlaceServiceLive,
    LegalEntityDayServiceLive,
    StockDayServiceLive,
    IdentityAssignmentServiceLive,
    StockConditionServiceLive,
    CashCloseServiceLive,
    MigrationSignOffServiceLive,
    ExchangeRateServiceLive,
    ApprovalServiceLive,
    DutyRulesLive,
    EmergencyAccessLive,
    EmergencySignInLive,
    SecondFactorLive,
    SignInLocksLive,
    SignInRulesLive,
    SignInHistoryLive,
    RuleHistoryLive,
    UpkeepLive,
    IdentityProviderLive,
    StepUpServiceLive,
    AccessReviewsLive,
    AccessRequestsLive,
    MemberWorkServiceLive,
    RoleTemplatesLive,
    RolesLive,
    ApplicationsLive,
    ApplicationConsentsLive,
    ApplicationRatesLive,
    ApplicationDeliveriesLive,
    TeamsLive,
    MembershipManagersLive,
    PurchaseDocumentServiceLive,
    OrderToCashServiceLive,
    OrderAdvancesServiceLive,
    PayeeAccountCheckServiceLive,
    OnboardingServiceLive,
  )

  return ErpExtensionServicesLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        CustomFieldReferencesLive,
        ProductCategoryServiceLive,
        WorkingCalendarServiceLive,
      ),
    ),
    Layer.provideMerge(ApplicationLive),
  )
}

export const makeApplicationLive = serviceLayers
