import { useMemo } from "react";
import type { AnalogDevice, SpiceConfig } from "shared";
import type { ExtractedNet } from "../../lib/extraction";
import { netDisplayName } from "../../lib/labels";
import { InteractiveAnalogSchematic } from "../netlist/InteractiveAnalogSchematic";

interface Props {
  devices: AnalogDevice[];
  nets: ExtractedNet[];
  moduleName: string;
  scopeKey: string;
  spiceConfig?: SpiceConfig;
  loading?: boolean;
}

/** Cell-scoped adapter for the same NetlistDraw canvas used by Analog Netlist. */
export function CellAnalogSchematicCanvas({ devices, nets, moduleName, scopeKey, spiceConfig }: Props) {
  const namedNets = useMemo(() => {
    const result = new Map<number, string>();
    for (const net of nets) result.set(net.id, netDisplayName(net));
    return result;
  }, [nets]);

  return (
    <div style={{ width: "100%", height: "100%", minHeight: 0 }}>
      <InteractiveAnalogSchematic
        devices={devices}
        namedNets={namedNets}
        scopeKey={`re-cell:${scopeKey}`}
        vdd={spiceConfig?.vdd ?? "VDD"}
        gnd={spiceConfig?.gnd ?? "GND"}
        compactToolbar
      />
    </div>
  );
}
