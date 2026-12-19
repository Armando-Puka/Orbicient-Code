import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

import { AppText as Text, type AppTextProps } from "./ui/AppText";

const ThemedPath = withUniwind(Path);

/** The product's wordmark: its name set in type, beside the slot's own "Code". */
export function OrbicientWordmark(props: Omit<AppTextProps, "children">) {
  return <Text {...props}>Orbicient</Text>;
}

/** The Twilight Spiral mark, thickened for icon slots too small to hold the wordmark. */
export function OrbicientMark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  return (
    <Svg height={props.height} width={props.height} viewBox="0 0 16 16">
      <ThemedPath
        fillRule="evenodd"
        d="M2.3 7.99C2.3 4.89 4.82 2.44 7.96 2.44C11.11 2.44 13.7 4.91 13.7 8.01C13.7 11.1 11.15 13.56 8.02 13.56C4.86 13.56 2.3 11.09 2.3 7.99ZM8.65 5.05C9.53 5 10.21 5.4 10.2 5.99C10.19 6.36 9.9 6.74 9.57 7C10.21 6.81 10.59 6.37 10.85 5.86C10.98 6.21 10.99 6.61 10.95 6.98C10.74 8.86 8.86 10.91 7.03 10.93C6.06 10.95 5.43 10.48 5.48 9.9C5.51 9.49 5.85 9.08 6.27 8.78C5.63 8.91 5.18 9.39 4.85 9.88C4.65 9.54 4.56 9.13 4.64 8.64C4.95 6.96 6.84 5.1 8.65 5.05Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
