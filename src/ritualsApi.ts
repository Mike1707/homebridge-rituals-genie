import fetch from 'node-fetch';
import {Hub} from './interfaces/hubResponse';
import {API_BASE_URL, PLUGIN_NAME} from './settings';

export type FanAttribute = 'fanc' | 'speedc';

export class RitualsApi {
    private token?: Promise<string>;
    private retryAfter = 0;

    constructor(private readonly email: string, private readonly password: string) {}

    private async request(path: string, token?: string, body?: Record<string, string>) {
        if (Date.now() < this.retryAfter) {
            throw new Error('Rituals API rate limit (HTTP 429), waiting to retry');
        }
        const response = await fetch(`${API_BASE_URL}/${path}`, {
            method: body ? 'POST' : 'GET',
            headers: {
                Accept: 'application/json',
                'User-Agent': PLUGIN_NAME,
                ...(token && {Authorization: token}),
                ...(body && {'Content-Type': 'application/json'}),
            },
            body: body && JSON.stringify(body),
            redirect: 'manual',
            timeout: 2500,
        });
        if (response.status === 429) {
            const retry = response.headers.get('retry-after') || '';
            const until = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
            this.retryAfter = Number.isFinite(until) ? until : Date.now() + 5 * 60_000;
        }
        return response;
    }

    private async login(): Promise<string> {
        const response = await this.request('account/token', undefined, {email: this.email, password: this.password});
        if (!response.ok) {
            response.body.destroy();
            throw new Error(`Rituals login failed (HTTP ${response.status})`);
        }
        const data = await response.json();
        if (typeof data?.success !== 'string' || !data.success) {
            throw new Error('Rituals login failed. Check the configured email and password.');
        }
        return data.success;
    }

    private async authenticatedRequest(path: string, body?: Record<string, string>) {
        for (let attempt = 0; attempt < 2; attempt++) {
            const hadToken = !!this.token;
            if (!this.token) {
                this.token = this.login().catch(error => {
                    this.token = undefined;
                    throw error;
                });
            }
            const login = this.token;
            const response = await this.request(path, await login, body);
            if (response.ok) {
                return response;
            }
            response.body.destroy();
            if (response.status === 401 && login === this.token) {
                this.token = undefined;
            }
            if (response.status !== 401 || !hadToken || attempt === 1) {
                throw new Error(`Rituals API request failed (HTTP ${response.status})`);
            }
        }
    }

    async getHubs(): Promise<Hub[]> {
        const response = await this.authenticatedRequest('account/hubs');
        const hubs = await response.json();
        if (!Array.isArray(hubs)) {
            throw new Error('Rituals returned an invalid list of diffusers');
        }
        return hubs;
    }

    async setAttribute(hash: string, attribute: FanAttribute, value: string) {
        const response = await this.authenticatedRequest(`hubs/${encodeURIComponent(hash)}/attributes/${attribute}`, {[attribute]: value});
        // The write endpoint can acknowledge a command with an empty body.
        await response.text();
    }
}
