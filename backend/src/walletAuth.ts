import { getAddress, verifyMessage } from 'ethers';

export function normalizeAddress(address: string): string {
  return getAddress(address).toLowerCase();
}

export function walletPlaceholderEmail(address: string): string {
  return `${normalizeAddress(address)}@wallet.vhand.app`;
}

export function legacyWalletEmails(address: string): string[] {
  const lower = normalizeAddress(address);
  return [`${lower}@wallet.vhand.app`, `${lower}@wallet.vhand.local`];
}

export function walletSignInMessage(address: string, nonce: string): string {
  return [
    'vhand wants you to sign in with your wallet',
    `Address: ${getAddress(address)}`,
    `Nonce: ${nonce}`,
    'Chain ID: 46630',
    'This signature proves wallet ownership. It does not authorize a transaction or a withdrawal.',
  ].join('\n');
}

export function recoverSigner(message: string, signature: string): string {
  return normalizeAddress(verifyMessage(message, signature));
}
