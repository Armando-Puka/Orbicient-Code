import type { ColorValue } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedCircle = withUniwind(Circle);

/** A placeholder "O" for icon slots too small to hold the wordmark. */
export function OrbicientMark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  return (
    <Svg height={props.height} width={props.height} viewBox="0 0 16 16">
      <ThemedCircle
        cx={8}
        cy={8}
        r={5.5}
        fill="none"
        strokeWidth={2}
        color={props.color}
        colorClassName={props.colorClassName}
        stroke="currentColor"
      />
    </Svg>
  );
}
