/**
 * Account security strings: sign-in step 2, password reset, email links, the
 * Account security dialog and the withdrawal address book. Merged into `en`.
 */
export const securityEn = {
  security: 'Account security',
  secEmail: 'Email',
  secEmailVerified: 'Confirmed',
  secEmailNotYet: 'Not confirmed',
  secEmailUnverified: 'Not confirmed yet. You need a confirmed email to withdraw.',
  secResend: 'Send the link again',
  secResent: 'Sent. Check your inbox and spam folder.',
  secResendLimited: 'You’ve asked for a few links already. Try again in an hour.',
  sec2fa: 'Two-factor sign-in',
  sec2faOff:
    'Off. When it’s on, signing in and withdrawing need a code from an authenticator app on your phone.',
  sec2faOn: 'On. Recovery codes left: {n}.',
  sec2faNeededAbove: 'Withdrawals over {amount} need it on.',
  sec2faSetup: 'Set up',
  sec2faScan:
    'Scan this with an authenticator app (Google Authenticator, Authy, 1Password and others), or type the key in by hand.',
  sec2faKey: 'Key',
  sec2faEnter: 'Then enter the 6-digit code the app shows.',
  sec2faConfirm: 'Turn on',
  sec2faBadCode:
    'That code didn’t match. Check your phone’s clock is right and try the newest code.',
  sec2faCodesTitle: 'Save your recovery codes',
  sec2faCodesBody:
    'Each code works once, if you lose your phone. Keep them somewhere safe: we can’t show them again.',
  sec2faCopyCodes: 'Copy codes',
  sec2faCodesSaved: 'I’ve saved them',
  sec2faDisable: 'Turn off',
  sec2faDisablePrompt:
    'Enter a code from your app or a recovery code. Withdrawals pause for {hours} hours afterwards.',
  secPassword: 'Password',
  secPasswordCurrent: 'Current password',
  secPasswordNew: 'New password (10 or more characters)',
  secPasswordChange: 'Change password',
  secPasswordChanged:
    'Password changed. Other devices were signed out, and withdrawals pause for {hours} hours.',
  secPasswordNone:
    'You sign in with Google. To add a password, use “Forgot password?” on the sign-in screen.',
  secErr_bad_password: 'Your current password is wrong.',
  secErr_weak_password: 'Use at least 10 characters.',
  secErr_no_password: 'This account has no password yet.',
  secErr_rate_limited: 'Too many tries. Wait a minute.',
  secErr_bad_code: 'That code didn’t match. Try the newest one.',
  secErr_already_on: 'Two-factor sign-in is already on.',
  secSessions: 'Signed-in devices',
  secDevice: '{browser} on {os}',
  secUnknownDevice: 'Unknown device',
  secThisDevice: 'This device',
  secSignedIn: 'Signed in {when} · {ip}',
  secSignOutOthers: 'Sign out everywhere else',
  secSignedOutOthers: 'Signed out of {n} other devices.',
  secAddresses: 'Withdrawal addresses',
  secAddressesNote:
    'Withdrawals only go to saved addresses. A new address needs the link we email you, and can be used {hours} hours after you add it.',
  secAddressNone: 'No saved addresses yet.',
  secAddressPlaceholder: 'Solana wallet address',
  secAddressLabel: 'Name (optional), for example Phantom',
  secAddressAdd: 'Add address',
  secAddressAdded: 'Check your email to confirm it. You can use it from {when}.',
  secAddressResent: 'We sent the confirmation link again.',
  secAddrStatus_pending_email: 'Waiting for the email link',
  secAddrStatus_on_hold: 'Usable from {when}',
  secAddrStatus_ready: 'Ready',
  secAddressRemove: 'Remove',
  secAddrErr_invalid_address: 'That is not a valid Solana wallet address.',
  secAddrErr_own_address: 'That is one of our addresses.',
  secAddrErr_already_saved: 'That address is already saved.',
  secAddrErr_address_limit: 'You can save up to 5 addresses. Remove one first.',
  secAddrErr_rate_limited: 'Too many confirmation emails. Try again in an hour.',
  secFrozen:
    'Withdrawals are paused until {when} because your password or two-factor setting changed. This protects your balance if someone else made the change.',

  forgotPassword: 'Forgot password?',
  resetTitle: 'Reset your password',
  resetIntro:
    'Enter your account email. If it has an account, we’ll send a link that works for 30 minutes.',
  resetSend: 'Send link',
  resetSent: 'If that email has an account, a link is on its way. Check your spam folder too.',
  resetNewTitle: 'Choose a new password',
  resetNewNote:
    'You’ll be signed out everywhere, and withdrawals pause for 24 hours to protect your balance.',
  resetSave: 'Save password',
  resetDone: 'Password saved. Sign in with your new password.',
  resetBadLink: 'This link has expired or was already used. Ask for a new one.',
  twoFaTitle: 'Two-factor sign-in',
  twoFaPrompt: 'Enter the 6-digit code from your authenticator app, or one of your recovery codes.',
  twoFaCode: 'Code',
  twoFaVerify: 'Sign in',
  twoFaBad: 'That code didn’t work. Try the newest one.',
  twoFaExpired: 'This sign-in timed out. Please sign in again.',
  verifyDone: 'Email confirmed. Thanks!',
  verifyBad:
    'This link has expired or was already used. You can ask for a new one in Account security.',
  addrConfirmTitle: 'Confirm a withdrawal address',
  addrConfirmBody: 'Only confirm this if you added the address yourself:',
  addrConfirmButton: 'Confirm this address',
  addrConfirmDone: 'Confirmed. You can withdraw to it from {when}.',
  addrConfirmBad: 'This link has expired or was already used.',
  addrConfirmNotMe:
    'If you didn’t add it, close this, change your password and remove the address.',

  wdSendTo: 'Send to',
  wdManage: 'Withdrawal addresses',
  wdNoAddress:
    'Add a withdrawal address first. New addresses need an email confirmation and a {hours}-hour wait.',
  wdWaitHold:
    'Your new address can be used from {when}. The wait protects your balance if someone else gets into your account.',
  wdWaitEmail:
    'Confirm your address with the link we emailed you, then it can be used after its hold.',
  wdCode: '2FA code',
  wd_withdrawals_frozen:
    'Withdrawals are paused for a while after a password or two-factor change. See Account security.',
  wd_address_not_saved:
    'Withdrawals only go to saved addresses. Add it under Withdrawal addresses.',
  wd_address_unconfirmed: 'Confirm this address with the link we emailed you first.',
  wd_address_on_hold:
    'This address is still in its safety hold. Account security shows when it’s ready.',
  wd_two_factor_required:
    'Withdrawals this large need two-factor sign-in. Turn it on in Account security.',
  wd_code_required: 'Enter the code from your authenticator app.',
  wd_bad_code: 'That code didn’t match. Try the newest one.',
  verifyBanner: 'Confirm your email to withdraw. We sent a link to {email}.',
} as const;
