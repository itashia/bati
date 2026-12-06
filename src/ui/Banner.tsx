import React from 'react';
import { Box, Text } from 'ink';
import Gradient from 'ink-gradient';
import BigText from 'ink-big-text';
import { useTheme } from './presentation.js';

export const Banner = ({ colors, compact }: { colors: string[]; compact: boolean }) => {
  const theme = useTheme();
  return (
  <Box flexDirection="column" marginBottom={1}>
    <Gradient colors={colors}>
      {compact ? <Text bold> bati </Text> : <BigText text="bati" font="block" />}
    </Gradient>
    {!compact && <Text color={theme.dim}>Repository toolkit</Text>}
  </Box>
);
};
