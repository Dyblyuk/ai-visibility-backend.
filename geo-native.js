// Native SendPulse UI v6. The prior flow remains available for rollback.
export const legacyGeoFlow='6b0d7e7963744437a507da1a';
export const nativeGeoFlow='6b0f029506269758a9048ed8';
export const nativeGeoOpen='5868f93d-2f34-4165-9e4e-cebef9bb7e7d';
export const nativeGeoBlocks=Object.freeze({
 basic:'991d3e8e-cc26-4b2b-9173-56e8470f2d85',
 service:'2aea7171-efa3-48db-a4d6-870e5782dead',
 need:'2aea7171-efa3-48db-a4d6-870e5782dead',
 offer:'a92e0d89-4338-4b59-b29a-27e924cfcb25',
 chatgpt:'9f2e1acc-0472-48b8-9e3e-2e1492383dd7',
 forecast:'af9d9390-7a7f-4c87-b84e-d4c2f952c65c',
 custom:'d6790efd-95f5-4747-b397-8a6bdcd0cb18',
 needfree:'d6790efd-95f5-4747-b397-8a6bdcd0cb18',
 audit:'2fd87b68-0dc2-4d97-a066-a5a4df777baa',
 request_ok:'2fd87b68-0dc2-4d97-a066-a5a4df777baa',
 accepted:'2fd87b68-0dc2-4d97-a066-a5a4df777baa',
 closed:'2fd87b68-0dc2-4d97-a066-a5a4df777baa'
});
export function geoNativeTarget(){
 return process.env.GEO_NATIVE_FLOW_ID===nativeGeoFlow
  ?{flowId:nativeGeoFlow,blockId:nativeGeoOpen}
  :{flowId:legacyGeoFlow,blockId:'8b320e9b-ca17-46be-a117-fad3873649fb'};
}
