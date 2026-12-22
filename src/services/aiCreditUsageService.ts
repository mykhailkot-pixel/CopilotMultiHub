import { GitHubAuth } from '../auth/githubAuth';
import { GitHubAccount } from '../types/account';

const API_VERSION = '2026-03-10';

export type AiCreditUsage =
  | { readonly available: true; readonly creditsUsed: number }
  | { readonly available: false; readonly reason: string };

interface BillingUsageResponse {
  readonly user: string;
  readonly usageItems: readonly {
    readonly grossQuantity: number;
  }[];
}

export class AiCreditUsageService {
  constructor(private readonly auth: GitHubAuth) {}

  async getCurrentMonthUsage(account: GitHubAccount): Promise<AiCreditUsage> {
    try {
      const session = await this.auth.getSession(account);
      if (!session) {
        return { available: false, reason: 'GitHub usage access not available' };
      }

      const now = new Date();
      const query = new URLSearchParams({
        year: String(now.getUTCFullYear()),
        month: String(now.getUTCMonth() + 1)
      });
      const username = encodeURIComponent(account.label);
      const response = await fetch(
        `https://api.github.com/users/${username}/settings/billing/ai_credit/usage?${query}`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${session.accessToken}`,
            'X-GitHub-Api-Version': API_VERSION
          },
          signal: AbortSignal.timeout(10_000)
        }
      );

      if (!response.ok) {
        const apiMessage = await getApiErrorMessage(response);
        return {
          available: false,
          reason: getUnavailableReason(response.status, apiMessage)
        };
      }

      const body: unknown = await response.json();
      if (!isBillingUsageResponse(body)) {
        return { available: false, reason: 'GitHub returned an unexpected usage response' };
      }
      if (body.user.toLowerCase() !== account.label.toLowerCase()) {
        return { available: false, reason: 'GitHub returned usage for a different account' };
      }

      const creditsUsed = body.usageItems.reduce((total, item) => {
        const quantity = item.grossQuantity;
        return typeof quantity === 'number' && Number.isFinite(quantity) && quantity > 0
          ? total + quantity
          : total;
      }, 0);

      return { available: true, creditsUsed };
    } catch (error) {
      return {
        available: false,
        reason: error instanceof Error ? error.message : 'Unable to retrieve GitHub usage'
      };
    }
  }
}

async function getApiErrorMessage(response: Response): Promise<string | undefined> {
  try {
    const body: unknown = await response.json();
    if (
      typeof body === 'object'
      && body !== null
      && 'message' in body
      && typeof body.message === 'string'
    ) {
      return body.message;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function getUnavailableReason(status: number, apiMessage: string | undefined): string {
  if (status === 401) {
    return 'GitHub sign-in expired or was denied; sign in again';
  }
  if (status === 403 || status === 404) {
    return 'GitHub does not expose personal usage for this account (common for org/enterprise Copilot plans)';
  }
  return `GitHub usage API returned HTTP ${status}${apiMessage ? `: ${apiMessage}` : ''}`;
}

function isBillingUsageResponse(value: unknown): value is BillingUsageResponse {
  if (
    typeof value !== 'object'
    || value === null
    || !('usageItems' in value)
    || !('user' in value)
    || typeof value.user !== 'string'
  ) {
    return false;
  }
  return Array.isArray(value.usageItems)
    && value.usageItems.every(item =>
      typeof item === 'object'
      && item !== null
      && 'grossQuantity' in item
      && typeof item.grossQuantity === 'number'
      && Number.isFinite(item.grossQuantity)
    );
}
