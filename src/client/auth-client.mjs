import {createAuthClient} from 'better-auth/client';
import {adminClient, deviceAuthorizationClient, usernameClient} from 'better-auth/client/plugins';
import {passkeyClient} from '@better-auth/passkey/client';

const authClient = createAuthClient({
    baseURL: typeof window !== 'undefined' ? window.location.origin : '',
    plugins: [
        usernameClient(),
        adminClient(),
        deviceAuthorizationClient(),
        passkeyClient()
    ]
});

if (typeof window !== 'undefined') {
    window.authClient = authClient;
}

export {authClient};
