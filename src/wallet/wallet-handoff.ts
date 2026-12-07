import {
  projectUiLabel,
  type OperationProjection,
  type StrategyApplicationService,
  type UiExecutionLabel,
} from '../domain/service.js';
import type { OperationRecord } from '../domain/types.js';
import type { SignedTransactionEnvelope } from '../adapters/rpc.js';

export class WalletSigningRejectedError extends Error {
  readonly code = 'WALLET_SIGNATURE_REJECTED';
  constructor(message = 'User rejected signature request in wallet') {
    super(message);
    this.name = 'WalletSigningRejectedError';
  }
}

export interface BrowserWalletAdapter {
  readonly walletPublicKey: string;
  signPreparedTransaction(
    leg: 'spot' | 'perp',
    prepare: () => Promise<SignedTransactionEnvelope>,
  ): Promise<SignedTransactionEnvelope>;
}

export interface BrowserUiStateView {
  readonly operationId: string | null;
  readonly uiLabel: UiExecutionLabel;
  readonly submitted: boolean;
  readonly headline: string;
  readonly spotTxSignature?: string;
  readonly perpTxSignature?: string;
  readonly canSubmit: boolean;
}

/**
 * Derive truthful browser UI view directly from domain/service state.
 * Never displays completion before confirmed + reconciled postconditions.
 */
export function renderTruthfulBrowserStatus(
  projection: OperationProjection,
): BrowserUiStateView {
  const op = projection.operation;
  const label = op ? projectUiLabel(op) : projection.uiLabel;

  let headline: string;
  switch (label) {
    case 'BLOCKED':
      headline = `Blocked: ${projection.reasonCodes.join(', ') || 'Policy or authority check failed'}`;
      break;
    case 'ABSTAINED':
      headline = `Abstained: ${projection.reasonCodes.join(', ') || 'Entry criteria not met'}`;
      break;
    case 'AWAITING_SIGNATURE':
      headline = 'Approval received — waiting for wallet signature';
      break;
    case 'SIGNED_NOT_SUBMITTED':
      headline = 'Wallet signed — ready to broadcast (not yet submitted)';
      break;
    case 'SUBMITTED_CONFIRMATION_PENDING':
      headline = 'Transaction submitted — awaiting cluster confirmation';
      break;
    case 'CONFIRMED_RECONCILING':
      headline = 'Transaction confirmed — reconciling position and balances';
      break;
    case 'OUTCOME_UNKNOWN_RECONCILING':
      headline = 'Submission outcome unknown — reconciliation required before retry';
      break;
    case 'SUCCEEDED':
      headline = 'Executed and reconciled';
      break;
    case 'FAILED':
      headline = `Failed: ${op?.lastErrorCode ?? 'Execution failed'}`;
      break;
    case 'CANCELED':
      headline = 'Canceled before execution';
      break;
  }

  return {
    operationId: op?.operationId ?? null,
    uiLabel: label,
    submitted: projection.submitted,
    headline,
    spotTxSignature: op?.spotTxSignature,
    perpTxSignature: op?.perpTxSignature,
    canSubmit: projection.businessStatus === 'ALLOW' && label === 'AWAITING_SIGNATURE',
  };
}

/**
 * Browser-wallet signing handoff boundary.
 * Wallet rejection leaves operation non-submitted and does NOT fabricate a signature or completion.
 */
export async function handoffLegForWalletSignature(params: {
  service: StrategyApplicationService;
  operation: OperationRecord;
  leg: 'spot' | 'perp';
  wallet: BrowserWalletAdapter;
  prepareSignedTx: () => Promise<SignedTransactionEnvelope>;
}): Promise<
  | { readonly signed: true; readonly envelope: SignedTransactionEnvelope; readonly uiLabel: UiExecutionLabel }
  | { readonly signed: false; readonly rejected: true; readonly reason: string; readonly uiLabel: UiExecutionLabel }
> {
  try {
    const envelope = await params.wallet.signPreparedTransaction(
      params.leg,
      params.prepareSignedTx,
    );
    const updated = params.service.markLegSigned(
      params.operation.operationId,
      params.leg,
      envelope.signature,
    );
    return {
      signed: true,
      envelope,
      uiLabel: projectUiLabel(updated),
    };
  } catch (err) {
    if (err instanceof WalletSigningRejectedError) {
      return {
        signed: false,
        rejected: true,
        reason: err.message,
        uiLabel: projectUiLabel(params.operation),
      };
    }
    throw err;
  }
}
