import {API, APIEvent, DynamicPlatformPlugin, Logger, PlatformAccessory, PlatformConfig} from 'homebridge';
import {FanAccessory} from './FanAccessory';
import {Hub} from './interfaces/hubResponse';
import {FanAttribute, RitualsApi} from './ritualsApi';
import {PLATFORM_NAME, PLUGIN_NAME} from './settings';

const POLL_INTERVAL = 5 * 60_000;

export class RitualsGeniePlatform implements DynamicPlatformPlugin {
    public readonly Service = this.api.hap.Service;
    public readonly Characteristic = this.api.hap.Characteristic;
    private readonly rituals = new RitualsApi(this.config.email, this.config.password);
    private readonly uuid = this.api.hap.uuid.generate('fan');
    private fan?: FanAccessory;
    private serial?: string;
    private timer?: NodeJS.Timeout;
    private stopped = false;
    private pendingWrite: Promise<void> = Promise.resolve();
    private writeRevision = 0;
    hub?: Hub;

    constructor(public readonly log: Logger, public readonly config: PlatformConfig, public readonly api: API) {
        this.api.on(APIEvent.DID_FINISH_LAUNCHING, () => void this.poll());
        this.api.on(APIEvent.SHUTDOWN, () => {
            this.stopped = true;
            if (this.timer) {
                clearTimeout(this.timer);
            }
        });
    }

    configureAccessory(accessory: PlatformAccessory) {
        if (accessory.UUID === this.uuid) {
            const serial = accessory.getService(this.Service.AccessoryInformation)!.getCharacteristic(this.Characteristic.SerialNumber).value;
            if (typeof serial === 'string' && serial && serial !== 'Default-SerialNumber') {
                this.serial = serial;
            }
            this.fan = new FanAccessory(this, accessory);
        }
    }

    private async poll() {
        const revision = this.writeRevision;
        try {
            const hubs = await this.rituals.getHubs();
            const hub = this.serial ? hubs.find(item => item?.hublot === this.serial) : hubs[0];
            if (!hub?.hash || !hub.hublot) {
                throw new Error(this.serial ? 'Previously paired diffuser not found on this account' : 'No diffuser found on this account');
            }
            if (this.stopped || revision !== this.writeRevision) {
                return;
            }
            this.serial = hub.hublot;
            this.hub = hub;
            if (!this.fan) {
                const accessory = new this.api.platformAccessory('Genie', this.uuid);
                accessory.context.displayName = this.config.name;
                this.fan = new FanAccessory(this, accessory);
                this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
            } else {
                this.fan.update();
            }
        } catch (error) {
            if (!this.stopped && revision === this.writeRevision) {
                this.log.error('Could not refresh Rituals diffuser:', (error as Error).message);
                this.hub = undefined;
                this.fan?.update();
            }
        } finally {
            if (!this.stopped) {
                this.timer = setTimeout(() => void this.poll(), POLL_INTERVAL);
            }
        }
    }

    setAttribute(attribute: FanAttribute, value: string): Promise<void> {
        // HomeKit can send On and RotationSpeed together. Apply them in arrival order.
        const write = this.pendingWrite.then(async () => {
            const hub = this.hub;
            if (this.stopped || !hub || hub.status === 0) {
                throw this.unavailable();
            }
            if (attribute === 'speedc' && this.fan?.getOn() === false) {
                return;
            }
            try {
                await this.rituals.setAttribute(hub.hash, attribute, value);
            } catch (error) {
                this.log.error('Could not update Rituals diffuser:', (error as Error).message);
                throw this.unavailable();
            }
            // A poll started before this acknowledgement may contain the old setting.
            this.writeRevision++;
            if (!this.stopped && this.hub?.hash === hub.hash) {
                this.hub.attributeValues = {...this.hub.attributeValues, [attribute]: value};
                this.fan?.update();
            }
        });
        this.pendingWrite = write.catch(() => { /* Let subsequent commands run after a failed write. */ });
        return write;
    }

    unavailable() {
        return new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
}
