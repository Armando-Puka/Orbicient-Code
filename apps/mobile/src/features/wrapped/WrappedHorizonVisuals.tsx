import { ORBICIENT_MARK_PATH, WRAPPED_START as START } from "@t3tools/client-runtime/state/wrapped";
import { View } from "react-native";
import Svg, { Defs, G, LinearGradient, Mask, Path, Rect, Stop } from "react-native-svg";

/** The mark on its own reflection. */
export function MarkReflection({ width }: { readonly width: number }) {
  const mark = Math.min(220, Math.round(width * 0.54));
  const height = Math.round((mark * 11.12) / 11.4);
  const depth = Math.round(height * 0.86);
  return (
    <View>
      <View style={{ paddingHorizontal: 24 }}>
        <Svg width={mark} height={height} viewBox="2.3 2.44 11.4 11.12">
          <Path d={ORBICIENT_MARK_PATH} fillRule="evenodd" fill={START.accent} />
        </Svg>
      </View>
      <View
        style={{
          borderTopWidth: 3,
          borderTopColor: START.accent,
          experimental_backgroundImage: `linear-gradient(${START.water}, ${START.bg} 85%)`,
          paddingHorizontal: 24,
          height: depth,
          overflow: "hidden",
        }}
      >
        <Svg width={mark} height={height} viewBox="2.3 2.44 11.4 11.12">
          <Defs>
            <LinearGradient id="depth" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#fff" stopOpacity="0.42" />
              <Stop offset="0.72" stopColor="#fff" stopOpacity="0" />
            </LinearGradient>
            <Mask id="fade">
              <Rect x="0" y="2.44" width="16" height="11.12" fill="url(#depth)" />
            </Mask>
          </Defs>
          <G mask="url(#fade)">
            <Path
              d={ORBICIENT_MARK_PATH}
              fillRule="evenodd"
              fill={START.accent}
              transform="translate(0, 16) scale(1, -1)"
            />
          </G>
        </Svg>
      </View>
    </View>
  );
}
