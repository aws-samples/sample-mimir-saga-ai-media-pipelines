const { SSMClient, GetParameterCommand } = require('@aws-sdk/client-ssm');

const ssmClient = new SSMClient();

// Parameter names are set by the stack; the defaults are the CDK names.
const RUNTIME_ARN_PARAMETER = process.env.XML_PROCESSOR_RUNTIME_ARN_PARAMETER || '/MimirSagaAI/agentcore/xml_processor_agent/runtime-arn';
const MEMORY_ID_PARAMETER = process.env.SHARED_MEMORY_ID_PARAMETER || '/MimirSagaAI/agentcore/shared/memory-id';

exports.handler = async (event) => {
    console.log('Getting AgentCore parameters:', JSON.stringify(event, null, 2));
    
    try {
        // Get XML processor agent runtime ARN
        const runtimeResponse = await ssmClient.send(new GetParameterCommand({
            Name: RUNTIME_ARN_PARAMETER
        }));
        
        // Get shared memory ID  
        const memoryResponse = await ssmClient.send(new GetParameterCommand({
            Name: MEMORY_ID_PARAMETER
        }));
        
        const result = {
            xmlProcessorAgentRuntimeArn: runtimeResponse.Parameter.Value,
            sharedMemoryId: memoryResponse.Parameter.Value,
            // Pass through the original event data
            ...event
        };
        
        console.log('AgentCore parameters retrieved:', {
            runtimeArn: result.xmlProcessorAgentRuntimeArn,
            memoryId: result.sharedMemoryId
        });
        
        return result;
        
    } catch (error) {
        console.error('Error getting AgentCore parameters:', error);
        throw error;
    }
};
