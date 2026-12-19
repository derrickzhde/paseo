import React from "react";

// Real primitives for tests that mount their own navigator. NavigationContext stays the stub's
// so useFocusEffect below sees the navigation object a test provides.
export {
  createNavigationContainerRef,
  createNavigatorFactory,
  NavigationContainer,
  StackActions,
  StackRouter,
  useNavigationBuilder,
} from "@react-navigation/native";

export type ParamListBase = Record<string, object | undefined>;

export interface NavigationContainerRefWithCurrent<T extends ParamListBase> {
  current: NavigationContainerRef<T> | null;
}

export interface NavigationContainerRef<_T extends ParamListBase = ParamListBase> {
  dispatch(action: NavigationAction): void;
  getRootState(): unknown;
  getCurrentRoute(): unknown;
}

export interface NavigationAction {
  type: string;
  payload?: unknown;
  source?: string;
  target?: string;
}

const focusContext = React.createContext(true);

export const NavigationContext = React.createContext(null);
export const NavigationRouteContext = React.createContext(null);

interface FocusNavigation {
  isFocused(): boolean;
  addListener(event: "focus" | "blur", listener: () => void): () => void;
}

export const useIsFocused = () => React.useContext(focusContext);

// The navigation object a test provides; a placeholder otherwise, as in the expo-router stub.
export const useNavigation = () => React.useContext(NavigationContext) ?? {};

// React Navigation's focus semantics when a test provides a navigation object; a no-op otherwise.
export const useFocusEffect = (effect: () => void | (() => void)) => {
  const navigation = React.useContext(NavigationContext) as FocusNavigation | null;
  React.useEffect(() => {
    if (!navigation) return;
    let focused = false;
    let cleanup: void | (() => void);
    const enter = () => {
      if (focused) return;
      focused = true;
      cleanup = effect();
    };
    if (navigation.isFocused()) enter();
    const unsubscribeFocus = navigation.addListener("focus", enter);
    const unsubscribeBlur = navigation.addListener("blur", () => {
      cleanup?.();
      cleanup = undefined;
      focused = false;
    });
    return () => {
      cleanup?.();
      unsubscribeFocus();
      unsubscribeBlur();
    };
  }, [effect, navigation]);
};
