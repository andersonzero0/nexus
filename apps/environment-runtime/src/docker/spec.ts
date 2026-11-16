import type { ContainerCreateOptions, NetworkCreateOptions } from "dockerode";
import { STREAM_BASIC_AUTH_USER, type Resolution } from "@nexus/contracts";

/**
 * THE container invariants (contracts/environment-runtime.md §A). This is the only place a container spec is built and
 * none of these values is an input: the HTTP API has no field that reaches `HostConfig`, so there is nothing to override.
 */
export const CONTAINER_CAPS_ADD = ["CHOWN", "SETUID", "SETGID", "DAC_OVERRIDE", "FOWNER", "KILL", "SETFCAP", "FSETID"] as const;
export const PIDS_LIMIT = 2048;
export const SHM_BYTES = 1024 * 1024 * 1024;
export const CONFIG_MOUNT = "/config";
export const STREAM_USER = STREAM_BASIC_AUTH_USER;

export const containerName = (id: string): string => `nexus-env-${id}`;
export const networkName = (id: string): string => `nexus-env-${id}`;
export const volumeName = (id: string): string => `nexus-env-${id}-config`;

export interface ContainerInput {
  readonly id: string;
  readonly imageRef: string;
  readonly cpuCores: number;
  readonly memoryMb: number;
  readonly resolution: Resolution | undefined;
  readonly secrets: { readonly envAgentToken: string; readonly streamPassword: string; readonly streamMasterToken: string };
}

export function buildNetworkSpec(id: string): NetworkCreateOptions {
  return { Name: networkName(id), Driver: "bridge", Internal: false, EnableIPv6: false, Labels: { "nexus.environment": id, "nexus.managed": "true" }, Options: { "com.docker.network.bridge.enable_icc": "true" } };
}

export function buildContainerSpec(i: ContainerInput): ContainerCreateOptions {
  const memory = i.memoryMb * 1024 * 1024;
  const env = [
    "PUID=1000",
    "PGID=1000",
    `CUSTOM_USER=${STREAM_USER}`,
    `PASSWORD=${i.secrets.streamPassword}`,
    `SELKIES_MASTER_TOKEN=${i.secrets.streamMasterToken}`,
    `NEXUS_ENV_AGENT_TOKEN=${i.secrets.envAgentToken}`,
    "HARDEN_DESKTOP=true",
    "SELKIES_ENABLE_CLIPBOARD=false",
    "SELKIES_FILE_TRANSFERS=none",
    "SELKIES_CLIPBOARD_ENABLED=false",
    "SELKIES_AUDIO_ENABLED=false",
    "SELKIES_MICROPHONE_ENABLED=false",
    "SELKIES_WEBCAM_ENABLED=false",
    "SELKIES_GAMEPAD_ENABLED=false",
    "SELKIES_COMMAND_ENABLED=false",
    "SELKIES_PRINTING_ENABLED=false",
    // Chromium cannot create its sandbox under CapDrop ALL + no-new-privileges (ADR-0006, spike S3).
    "CHROMIUM_FLAGS=--no-sandbox",
    ...(i.resolution ? [`SELKIES_MANUAL_WIDTH=${String(i.resolution.width)}`, `SELKIES_MANUAL_HEIGHT=${String(i.resolution.height)}`, "SELKIES_IS_MANUAL_RESOLUTION_MODE=true"] : []),
  ];
  return {
    name: containerName(i.id),
    Image: i.imageRef,
    Env: env,
    Labels: { "nexus.environment": i.id, "nexus.managed": "true" },
    // No ExposedPorts / PortBindings: nothing is published to the host.
    HostConfig: {
      NetworkMode: networkName(i.id),
      Mounts: [{ Type: "volume", Source: volumeName(i.id), Target: CONFIG_MOUNT, ReadOnly: false }],
      CapDrop: ["ALL"],
      CapAdd: [...CONTAINER_CAPS_ADD],
      SecurityOpt: ["no-new-privileges"],
      Privileged: false,
      PublishAllPorts: false,
      PidsLimit: PIDS_LIMIT,
      NanoCpus: Math.round(i.cpuCores * 1e9),
      Memory: memory,
      MemorySwap: memory,
      ShmSize: SHM_BYTES,
      RestartPolicy: { Name: "no" },
    },
    NetworkingConfig: { EndpointsConfig: { [networkName(i.id)]: {} } },
  };
}
