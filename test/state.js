const assert = require('assert').strict;
const http = require('http');
const {once} = require('events');
const {HomebridgeAPI} = require('homebridge/lib/api');
const settings = require('../dist/settings');

// Use Homebridge's real characteristic handlers against a local Rituals API fixture.
async function main() {
    const requests = [];
    let token = 'test-token';
    let hubs = [{hash: 'paired', hublot: 'LOT-test', status: 1, attributeValues: {fanc: '1', speedc: '2'}}];
    let readStatus = 200;
    let holdRead;
    let writeStatus = 204;
    const server = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) {
            chunks.push(chunk);
        }
        const raw = Buffer.concat(chunks).toString();
        const body = raw && JSON.parse(raw);
        requests.push([req.method, req.url, body]);
        res.setHeader('Content-Type', 'application/json');
        if (req.method === 'POST' && req.url === '/apiv2/account/token') {
            assert.deepEqual(body, {email: 'test@example.invalid', password: 'fixture'});
            return res.end(JSON.stringify({success: token}));
        }
        if (req.headers.authorization !== token) {
            res.writeHead(401);
            return res.end();
        }
        if (req.method === 'GET' && req.url === '/apiv2/account/hubs') {
            const snapshot = JSON.stringify(hubs);
            if (holdRead) {
                await holdRead();
            }
            res.writeHead(readStatus, readStatus === 429 ? {'Retry-After': '60'} : {});
            return res.end(snapshot);
        }
        assert.equal(req.method, 'POST');
        assert.match(req.url, /^\/apiv2\/hubs\/paired\/attributes\/(fanc|speedc)$/);
        res.writeHead(writeStatus);
        res.end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    settings.API_BASE_URL = `http://127.0.0.1:${server.address().port}/apiv2`;

    const api = new HomebridgeAPI();
    const errors = [];
    const log = {error: (...args) => errors.push(args.join(' '))};
    let platform;
    let newApi;
    api.on('registerPlatform', (name, Platform) => {
        platform = new Platform(log, {name: 'Genie', email: 'test@example.invalid', password: 'fixture'}, api);
    });
    require('..')(api);
    const {Characteristic, Service, HAPStatus} = api.hap;
    const accessory = new api.platformAccessory('Genie', api.hap.uuid.generate('fan'));
    accessory.context.displayName = 'Genie';
    accessory.getService(Service.AccessoryInformation).setCharacteristic(Characteristic.SerialNumber, 'LOT-test');
    platform.configureAccessory(accessory);
    const fan = accessory.getService(Service.Fan);
    const on = fan.getCharacteristic(Characteristic.On);
    const speed = fan.getCharacteristic(Characteristic.RotationSpeed);
    const read = () => Promise.all([on.handleGetRequest(), speed.handleGetRequest()]);
    const unavailable = characteristic => assert.rejects(characteristic.handleGetRequest(),
        error => error === HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    // Trigger the next scheduled refresh without waiting for the five-minute interval.
    const poll = () => {
        clearTimeout(platform.timer);
        return platform.poll();
    };
    try {
        await Promise.all([unavailable(on), unavailable(speed)]);
        assert.equal(requests.length, 0);
        // The paired diffuser may no longer be the first in the account.
        hubs.unshift({hash: 'other', hublot: 'LOT-other', status: 1, attributeValues: {fanc: '0'}});
        await poll();
        assert.deepEqual(await read(), [true, 66]);
        assert.equal(requests.length, 2);

        let releaseRead;
        let signalRead;
        const arrived = new Promise(resolve => { signalRead = resolve; });
        holdRead = () => new Promise(resolve => { releaseRead = resolve; signalRead(); });
        const delayed = poll();
        await arrived;
        assert.deepEqual(await read(), [true, 66]);
        assert.equal(requests.length, 3);
        await on.handleSetRequest(false);
        releaseRead();
        holdRead = undefined;
        await delayed;
        assert.deepEqual(await read(), [false, 0]);
        await Promise.all([on.handleSetRequest(true), speed.handleSetRequest(99)]);
        assert.deepEqual(await read(), [true, 99]);
        assert.deepEqual(requests.slice(-3), [
            ['POST', '/apiv2/hubs/paired/attributes/fanc', {fanc: '0'}],
            ['POST', '/apiv2/hubs/paired/attributes/fanc', {fanc: '1'}],
            ['POST', '/apiv2/hubs/paired/attributes/speedc', {speedc: '3'}],
        ]);
        writeStatus = 503;
        await assert.rejects(speed.handleSetRequest(33), error => error === HAPStatus.SERVICE_COMMUNICATION_FAILURE);
        assert.deepEqual(await read(), [true, 99]);
        writeStatus = 204;
        token = 'renewed-test-token';
        const beforeRenewal = requests.length;
        await speed.handleSetRequest(33);
        assert.equal(requests.length - beforeRenewal, 3);
        assert.deepEqual(await read(), [true, 33]);

        readStatus = 503;
        await poll();
        assert.match(errors.pop(), /HTTP 503/);
        await Promise.all([unavailable(on), unavailable(speed)]);
        readStatus = 200;
        hubs[1].status = 0;
        await poll();
        await Promise.all([unavailable(on), unavailable(speed)]);
        hubs[1].status = 1;
        hubs[1].attributeValues = {fanc: 1};
        await poll();
        assert.equal(await on.handleGetRequest(), true);
        await unavailable(speed);
        hubs[1].attributeValues = {fanc: 0};
        await poll();
        assert.deepEqual(await read(), [false, 0]);
        hubs.pop();
        await poll();
        await Promise.all([unavailable(on), unavailable(speed)]);

        // A cloud request that never sends headers must expire and release the next poll.
        holdRead = () => new Promise(resolve => server.once('release-read', resolve));
        try {
            await poll();
            assert.match(errors.pop(), /timeout/i);
        } finally {
            server.emit('release-read');
            holdRead = undefined;
        }

        readStatus = 429;
        await poll();
        assert.match(errors.pop(), /HTTP 429/);
        const count = requests.length;
        await poll();
        assert.equal(requests.length, count);
        assert.match(errors.pop(), /429/);

        // A fresh installation discovers the first diffuser via the normal launch event.
        readStatus = 200;
        newApi = new HomebridgeAPI();
        new platform.constructor(log, platform.config, newApi);
        const registered = once(newApi, 'registerPlatformAccessories');
        newApi.signalFinished();
        const [[discovered]] = await registered;
        assert.equal(discovered.UUID, accessory.UUID);
        assert.equal(await discovered.getService(Service.Fan).getCharacteristic(Characteristic.On).handleGetRequest(), false);
    } finally {
        if (newApi) {
            newApi.signalShutdown();
        }
        api.signalShutdown();
        server.close();
    }
}

const deadline = setTimeout(() => { throw new Error('Timed out waiting for the fixture'); }, 15000);
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => clearTimeout(deadline));
